use crate::{
    codec::Codec,
    edit::{Cut, Kind, Word},
};
use serde::Serialize;
use std::ops::Range;
#[cfg(not(target_arch = "wasm32"))]
use std::{
    fs::OpenOptions,
    hash::{BuildHasher, RandomState},
    io::{self, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

const FILE_NAME: &str = "tab-audio-feedback.jsonl";
#[cfg(target_arch = "wasm32")]
const STORAGE_PREFIX: &str = "tab-audio-feedback:";

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Action {
    Suggest,
    Accept,
    Skip,
    Manual,
    Undo,
    Feedback,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Source {
    Detector,
    Agent,
    ManualTranscript,
    ManualToken,
}

#[derive(Clone, Serialize)]
pub struct TranscriptContext {
    pub overlapping_words: usize,
    words_before: Vec<Cut>,
    words_after: Vec<Cut>,
}

impl TranscriptContext {
    pub fn new(words: &[Word], cut: Cut) -> Self {
        let start = words.partition_point(|w| w.end <= cut.start);
        let end = words.partition_point(|w| w.start < cut.end);
        let timing = |w: &Word| Cut {
            start: w.start,
            end: w.end,
        };
        Self {
            overlapping_words: end.saturating_sub(start),
            words_before: words[start.saturating_sub(3)..start]
                .iter()
                .map(timing)
                .collect(),
            words_after: words[end..].iter().take(3).map(timing).collect(),
        }
    }
}

#[derive(Clone, Serialize)]
pub struct Context {
    pub recording_duration: f64,
    pub playhead: f64,
    pub prior_cuts: usize,
    pub transcript: TranscriptContext,
    pub token_frames: Option<Range<usize>>,
}

#[derive(Clone, Serialize)]
pub struct Edit {
    pub source: Source,
    pub kind: Option<Kind>,
    pub planner: Option<&'static str>,
    pub seam_warning: Option<bool>,
    pub requested_cut: Cut,
    pub effective_cut: Cut,
    pub codec: Codec,
    pub context: Context,
}

#[derive(Serialize)]
struct Event {
    schema: u8,
    session_id: String,
    event_id: u64,
    timestamp_ms: u64,
    action: Action,
    proposal_id: Option<u64>,
    undoes_event_id: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    note: Option<String>,
    #[serde(flatten)]
    edit: Edit,
}

pub struct Dataset {
    session_id: String,
    next_event_id: u64,
    history: Vec<Event>,
    future: Vec<Event>,
    pub error: Option<String>,
    #[cfg(not(target_arch = "wasm32"))]
    path: PathBuf,
}

impl Default for Dataset {
    fn default() -> Self {
        Self::new()
    }
}

impl Dataset {
    pub fn new() -> Self {
        #[cfg(not(target_arch = "wasm32"))]
        let nonce = RandomState::new().hash_one(std::process::id());
        #[cfg(target_arch = "wasm32")]
        let nonce = (js_sys::Math::random() * (1_u64 << 53) as f64) as u64;
        Self {
            session_id: format!("{}-{nonce:x}", now_ms()),
            next_event_id: 1,
            history: Vec::new(),
            future: Vec::new(),
            error: None,
            #[cfg(not(target_arch = "wasm32"))]
            path: std::env::var_os("TAB_AUDIO_FEEDBACK")
                .unwrap_or_else(|| FILE_NAME.into())
                .into(),
        }
    }

    fn event(&mut self, action: Action, proposal_id: Option<u64>, edit: Edit) -> Event {
        let event_id = self.next_event_id;
        self.next_event_id += 1;
        Event {
            schema: 2,
            session_id: self.session_id.clone(),
            event_id,
            timestamp_ms: now_ms(),
            action,
            proposal_id,
            undoes_event_id: None,
            note: None,
            edit,
        }
    }

    fn append_event(&self, event: &Event) -> Result<(), String> {
        serde_json::to_string(event)
            .map_err(|error| error.to_string())
            .and_then(|line| self.append(event, &line))
    }

    fn write(&mut self, event: &Event) {
        if let Err(error) = self.append_event(event) {
            self.error = Some(error);
        }
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn suggest(&mut self, edit: Edit) -> u64 {
        let event = self.event(Action::Suggest, Some(self.next_event_id), edit);
        self.write(&event);
        event.event_id
    }

    pub fn record(&mut self, action: Action, proposal_id: Option<u64>, edit: Edit) {
        self.clear_redo();
        self.record_change(action, proposal_id, edit);
    }

    pub fn note(&mut self, proposal_id: u64, edit: Edit, note: String) -> Result<(), String> {
        let mut event = self.event(Action::Feedback, Some(proposal_id), edit);
        event.note = Some(note);
        self.append_event(&event)
    }

    fn record_change(&mut self, action: Action, proposal_id: Option<u64>, edit: Edit) {
        let event = self.event(action, proposal_id, edit);
        self.write(&event);
        self.history.push(event);
    }

    fn undo_event(&mut self) -> Option<Event> {
        let previous = self.history.pop()?;
        let mut event = self.event(Action::Undo, previous.proposal_id, previous.edit.clone());
        event.undoes_event_id = Some(previous.event_id);
        self.future.push(previous);
        Some(event)
    }

    pub fn undo(&mut self) {
        if let Some(event) = self.undo_event() {
            self.write(&event);
        }
    }

    pub fn redo(&mut self) {
        if let Some(previous) = self.future.pop() {
            self.record_change(previous.action, previous.proposal_id, previous.edit);
        }
    }

    pub fn clear_redo(&mut self) {
        self.future.clear();
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn append(&self, _event: &Event, line: &str) -> Result<(), String> {
        append_jsonl(&self.path, line).map_err(|error| error.to_string())
    }

    #[cfg(target_arch = "wasm32")]
    fn append(&self, event: &Event, line: &str) -> Result<(), String> {
        let key = format!("{STORAGE_PREFIX}{}:{:020}", self.session_id, event.event_id);
        storage()?
            .set_item(&key, line)
            .map_err(|error| format!("{error:?}"))
    }
}

#[cfg(not(target_arch = "wasm32"))]
fn append_jsonl(path: &Path, line: &str) -> io::Result<()> {
    let mut file = OpenOptions::new()
        .read(true)
        .append(true)
        .create(true)
        .open(path)?;
    let separator = if file.metadata()?.len() == 0 {
        ""
    } else {
        let mut last = [0];
        file.seek(SeekFrom::End(-1))?;
        file.read_exact(&mut last)?;
        if last[0] == b'\n' { "" } else { "\n" }
    };
    file.write_all(format!("{separator}{line}\n").as_bytes())
}

#[cfg(not(target_arch = "wasm32"))]
fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

#[cfg(target_arch = "wasm32")]
fn now_ms() -> u64 {
    js_sys::Date::now() as u64
}

#[cfg(target_arch = "wasm32")]
fn storage() -> Result<web_sys::Storage, String> {
    web_sys::window()
        .ok_or("No browser window")?
        .local_storage()
        .map_err(|error| format!("{error:?}"))?
        .ok_or_else(|| "No local storage".into())
}

#[cfg(target_arch = "wasm32")]
pub fn export() -> Result<(), String> {
    let storage = storage()?;
    let jsonl = (|| -> Result<String, wasm_bindgen::JsValue> {
        let mut keys = Vec::new();
        for index in 0..storage.length()? {
            if let Some(key) = storage
                .key(index)?
                .filter(|key| key.starts_with(STORAGE_PREFIX))
            {
                keys.push(key);
            }
        }
        keys.sort_unstable();
        let mut jsonl = String::new();
        for key in keys {
            if let Some(line) = storage.get_item(&key)? {
                jsonl.push_str(&line);
                jsonl.push('\n');
            }
        }
        Ok(jsonl)
    })()
    .map_err(|error| format!("{error:?}"))?;
    if jsonl.is_empty() {
        return Err("No edit feedback recorded yet".into());
    }
    crate::web::download(jsonl.as_bytes(), FILE_NAME, "application/x-ndjson")
}

#[cfg(all(test, not(target_arch = "wasm32")))]
mod tests {
    use super::*;

    #[test]
    fn append_separates_an_unterminated_last_line() {
        let dataset = Dataset::new();
        let path = std::env::temp_dir().join(format!("tab-audio-{}.jsonl", dataset.session_id));
        std::fs::write(&path, "{\"interrupted\":").unwrap();
        append_jsonl(&path, "{\"event_id\":1}").unwrap();
        append_jsonl(&path, "{\"event_id\":2}").unwrap();
        let jsonl = std::fs::read_to_string(&path).unwrap();
        std::fs::remove_file(&path).unwrap();
        assert_eq!(
            jsonl,
            "{\"interrupted\":\n{\"event_id\":1}\n{\"event_id\":2}\n"
        );
    }

    #[test]
    fn jsonl_keeps_proposals_decisions_manual_examples_and_undo_links() {
        let mut dataset = Dataset::new();
        dataset.path = std::env::temp_dir().join(format!("tab-audio-{}.jsonl", dataset.session_id));
        std::fs::write(&dataset.path, "{\"schema\":1}\n").unwrap();
        let cut = Cut {
            start: 0.5,
            end: 1.5,
        };
        let words: Vec<_> = [0.0, 0.75, 1.5]
            .into_iter()
            .map(|start| Word {
                text: "private".into(),
                start,
                end: start + 0.5,
                paragraph: 0,
            })
            .collect();
        let edit = |source, kind| Edit {
            source,
            kind,
            planner: None,
            seam_warning: None,
            requested_cut: cut,
            effective_cut: cut,
            codec: Codec::Mimi,
            context: Context {
                recording_duration: 10.0,
                playhead: 0.25,
                prior_cuts: 0,
                transcript: TranscriptContext::new(&words, cut),
                token_frames: Some(5..15),
            },
        };
        let detector = || edit(Source::Detector, Some(Kind::Filler));
        dataset.undo();
        let proposal = dataset.suggest(detector());
        dataset.suggest(edit(Source::Agent, Some(Kind::Agent)));
        dataset.record(Action::Skip, Some(proposal), detector());
        dataset.undo();
        dataset.record(Action::Accept, Some(proposal), detector());
        dataset.record(Action::Manual, None, edit(Source::ManualToken, None));
        dataset.undo();
        dataset.undo();
        assert!(dataset.error.is_none());

        let jsonl = std::fs::read_to_string(&dataset.path).unwrap();
        std::fs::remove_file(&dataset.path).unwrap();
        assert!(jsonl.ends_with('\n'));
        assert!(!jsonl.contains("private"));
        let rows: Vec<serde_json::Value> = jsonl
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        assert_eq!(rows[0]["schema"], 1);
        let events = &rows[1..];
        let actions: Vec<_> = events
            .iter()
            .map(|row| row["action"].as_str().unwrap())
            .collect();
        assert_eq!(
            actions,
            [
                "suggest", "suggest", "skip", "undo", "accept", "manual", "undo", "undo"
            ]
        );
        for (index, event) in events.iter().enumerate() {
            assert_eq!(event["schema"], 2);
            assert_eq!(event["session_id"], dataset.session_id);
            assert_eq!(event["event_id"], index + 1);
            assert!(event["timestamp_ms"].as_u64().unwrap() > 0);
        }
        assert_eq!(events[0]["proposal_id"], proposal);
        assert_eq!(events[2]["proposal_id"], proposal);
        assert_eq!(events[4]["proposal_id"], proposal);
        assert_eq!(events[3]["undoes_event_id"], events[2]["event_id"]);
        assert_eq!(events[5]["source"], "manual_token");
        assert_eq!(events[5]["proposal_id"], serde_json::Value::Null);
        assert_eq!(events[6]["undoes_event_id"], events[5]["event_id"]);
        assert_eq!(events[7]["undoes_event_id"], events[4]["event_id"]);
        assert_eq!(events[7]["proposal_id"], proposal);
        assert_eq!(
            events[0]["context"]["token_frames"],
            serde_json::json!({"start": 5, "end": 15})
        );
        assert_eq!(
            events[0]["context"]["transcript"],
            serde_json::json!({
                "overlapping_words": 1,
                "words_before": [{"start": 0.0, "end": 0.5}],
                "words_after": [{"start": 1.5, "end": 2.0}]
            })
        );
    }

    #[test]
    fn feedback_is_linked_to_the_decision_without_changing_undo_history() {
        let mut dataset = Dataset::new();
        dataset.path = std::env::temp_dir().join(format!("tab-audio-{}.jsonl", dataset.session_id));
        let cut = Cut {
            start: 1.0,
            end: 2.0,
        };
        let edit = Edit {
            source: Source::Detector,
            kind: Some(Kind::Filler),
            planner: None,
            seam_warning: None,
            requested_cut: cut,
            effective_cut: cut,
            codec: Codec::Crossfade,
            context: Context {
                recording_duration: 3.0,
                playhead: 0.0,
                prior_cuts: 0,
                transcript: TranscriptContext::new(&[], cut),
                token_frames: None,
            },
        };
        let proposal = dataset.suggest(edit.clone());
        dataset.record(Action::Skip, Some(proposal), edit.clone());
        dataset.undo();
        let path = dataset.path.clone();
        dataset.path = path.join("unwritable");
        assert!(
            dataset
                .note(proposal, edit.clone(), "Retry me".into())
                .is_err()
        );
        dataset.path = path;
        dataset
            .note(proposal, edit, "Keep this hesitation".into())
            .unwrap();
        dataset.redo();
        let jsonl = std::fs::read_to_string(&dataset.path).unwrap();
        std::fs::remove_file(&dataset.path).unwrap();
        let rows: Vec<serde_json::Value> = jsonl
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        assert_eq!(rows.len(), 5);
        assert_eq!(rows[3]["action"], "feedback");
        assert_eq!(rows[3]["note"], "Keep this hesitation");
        assert_eq!(rows[3]["proposal_id"], proposal);
        assert_eq!(rows[4]["action"], "skip");
        assert_eq!(rows[4]["proposal_id"], proposal);
    }
}
