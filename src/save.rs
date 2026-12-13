use crate::{
    audio::Audio,
    codec::Codec,
    edit::{Cut, Suggestion, Word},
    infill::Proposal,
    session::{Decision, Session},
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
pub struct Checkpoint {
    reviews: Vec<Review>,
    manual: Vec<Cut>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    typing: Vec<Proposal>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub aligned_words: Vec<Word>,
    #[serde(default, deserialize_with = "decode_codec")]
    pub codec: Codec,
}

fn decode_codec<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<Codec, D::Error> {
    let name = String::deserialize(deserializer)?;
    let value = serde::de::value::StrDeserializer::<D::Error>::new(&name);
    Ok(Codec::deserialize(value).unwrap_or_default())
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
struct Review {
    suggestion: Suggestion,
    decision: Decision,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    adjusted_cut: Option<Cut>,
}

impl Checkpoint {
    pub fn capture(
        session: &Session,
        suggestions: &[Suggestion],
        detector_count: usize,
        codec: Codec,
        adjusted_cut: impl Fn(usize) -> Option<Cut>,
    ) -> Self {
        let (detector, agent) = session.decisions.split_at(detector_count);
        Self {
            reviews: suggestions[..detector_count]
                .iter()
                .zip(detector)
                .enumerate()
                .filter(|(_, (_, decision))| **decision != Decision::Pending)
                .map(|(index, (&suggestion, &decision))| Review {
                    suggestion,
                    decision,
                    adjusted_cut: matches!(decision, Decision::Accepted | Decision::AcceptedDraft)
                        .then(|| adjusted_cut(index))
                        .flatten(),
                })
                .collect(),
            manual: session
                .manual
                .iter()
                .copied()
                .chain(
                    agent
                        .iter()
                        .zip(&suggestions[detector_count..])
                        .filter(|(decision, _)| **decision == Decision::Accepted)
                        .map(|(_, suggestion)| suggestion.cut),
                )
                .collect(),
            codec,
            typing: Vec::new(),
            aligned_words: Vec::new(),
        }
    }

    pub fn with_typing<'a>(mut self, edits: impl Iterator<Item = (usize, &'a Proposal)>) -> Self {
        let edits: Vec<_> = edits.collect();
        let ids: std::collections::BTreeMap<_, _> = edits
            .iter()
            .enumerate()
            .map(|(new, (old, _))| (*old, new))
            .collect();
        let remap = |(id, word)| Some((*ids.get(&id)?, word));
        self.typing = edits
            .into_iter()
            .map(|(_, edit)| {
                let mut edit = edit.clone();
                edit.anchor = edit
                    .anchor
                    .and_then(|(id, after)| Some((remap(id)?, after)));
                edit.removed = edit.removed.into_iter().filter_map(remap).collect();
                edit
            })
            .collect();
        self
    }

    pub fn restore(
        &self,
        session: &mut Session,
        audio: &Audio,
        suggestions: &[Suggestion],
        adjusted_cuts: &mut BTreeMap<usize, Cut>,
    ) -> Result<Vec<Proposal>, String> {
        if !self
            .manual
            .iter()
            .chain(self.reviews.iter().map(|review| &review.suggestion.cut))
            .chain(
                self.reviews
                    .iter()
                    .filter_map(|review| review.adjusted_cut.as_ref()),
            )
            .chain(self.typing.iter().filter_map(|edit| edit.cut.as_ref()))
            .all(|cut| cut.start >= 0.0 && cut.end > cut.start && cut.end.is_finite())
        {
            return Err("Saved edits do not match this recording".into());
        }
        for (index, edit) in self.typing.iter().enumerate() {
            let known_word =
                |(id, word): (usize, usize)| id < index && word < self.typing[id].words.len();
            if !(0.0..=audio.duration()).contains(&edit.at)
                || edit
                    .words
                    .iter()
                    .filter_map(|word| word.source.as_ref())
                    .any(|source| source.is_empty() || source.end > audio.frames.len())
                || edit.anchor.is_some_and(|(id, _)| {
                    !known_word(id) || audio.at(edit.at) != audio.at(self.typing[id.0].at)
                })
                || !edit.removed.iter().copied().all(known_word)
            {
                return Err("Saved transcript edits do not match this recording".into());
            }
        }
        session.manual.clone_from(&self.manual);
        let frames = |cut: Cut| (audio.at(cut.start), audio.at(cut.end));
        for review in &self.reviews {
            let suggestion = review.suggestion;
            let same_suggestion = |candidate: &Suggestion| {
                candidate.kind == suggestion.kind && frames(candidate.cut) == frames(suggestion.cut)
            };
            if let Some(index) = suggestions.iter().position(same_suggestion) {
                session.decisions[index] = review.decision;
                if let Some(cut) = review.adjusted_cut {
                    adjusted_cuts.insert(index, cut);
                }
            } else if review.decision == Decision::Accepted {
                session
                    .manual
                    .push(review.adjusted_cut.unwrap_or(suggestion.cut));
            }
        }
        let next = session.pending_from(0).next();
        session.focus = next;
        session.typing = vec![Decision::Accepted; self.typing.len()];
        Ok(self.typing.clone())
    }
}

pub enum State {
    Clean,
    Dirty,
    Saving(Checkpoint),
    Saved,
    Failed(String),
}

pub struct Save {
    pub state: State,
    saved: Checkpoint,
}

impl Save {
    pub fn new(saved: Checkpoint) -> Self {
        Self {
            state: State::Clean,
            saved,
        }
    }

    pub fn can_save(&self) -> bool {
        matches!(self.state, State::Dirty | State::Failed(_))
    }

    pub fn edited(&mut self, current: &Checkpoint) {
        if !matches!(self.state, State::Saving(_)) {
            self.state = if *current == self.saved {
                State::Clean
            } else {
                State::Dirty
            };
        }
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub fn codec_fallback(&mut self, current: &Checkpoint) {
        self.saved.codec = current.codec;
        self.edited(current);
    }

    pub fn request(&mut self, current: Checkpoint) {
        if self.can_save() {
            self.state = State::Saving(current);
        }
    }

    pub fn finish(
        &mut self,
        current: &Checkpoint,
        write: impl FnOnce(&Checkpoint) -> Result<(), String>,
    ) {
        let State::Saving(pending) = &self.state else {
            return;
        };
        self.state = match write(pending) {
            Ok(()) => {
                self.saved.clone_from(pending);
                if *current == self.saved {
                    State::Saved
                } else {
                    State::Dirty
                }
            }
            Err(error) if *current != self.saved => State::Failed(error),
            Err(_) => State::Clean,
        };
    }
}

pub fn key(audio: &Audio) -> String {
    audio_key(audio, "v2", f32::to_le_bytes)
}

pub fn browser_key(audio: &Audio) -> String {
    audio_key(audio, "pcm16", |sample| {
        crate::audio::pcm16(sample).to_le_bytes()
    })
}

fn audio_key<const N: usize>(
    audio: &Audio,
    version: &str,
    sample_bytes: impl Fn(f32) -> [u8; N],
) -> String {
    let mut hash = 0xcbf29ce484222325_u64;
    let mut add = |bytes: &[u8]| {
        for byte in bytes {
            hash = (hash ^ u64::from(*byte)).wrapping_mul(0x100000001b3);
        }
    };
    add(&audio.rate.to_le_bytes());
    add(&audio.channels.to_le_bytes());
    add(&(audio.frames.len() as u64).to_le_bytes());
    for frame in &audio.frames {
        for sample in frame {
            add(&sample_bytes(*sample));
        }
    }
    format!("tab-audio-edits-{version}-{hash:016x}")
}

pub fn load(key: &str) -> Result<Option<Checkpoint>, String> {
    read(key)?
        .map(|json| serde_json::from_str(&json).map_err(|error| error.to_string()))
        .transpose()
}

pub fn store(key: &str, checkpoint: &Checkpoint) -> Result<(), String> {
    let json = serde_json::to_string(checkpoint).map_err(|error| error.to_string())?;
    write(key, &json)
}

#[cfg(target_arch = "wasm32")]
fn storage() -> Result<web_sys::Storage, String> {
    web_sys::window()
        .ok_or("No browser window")?
        .local_storage()
        .map_err(|error| format!("{error:?}"))?
        .ok_or_else(|| "Browser storage is unavailable".into())
}

#[cfg(target_arch = "wasm32")]
fn read(key: &str) -> Result<Option<String>, String> {
    storage()?
        .get_item(key)
        .map_err(|error| format!("{error:?}"))
}

#[cfg(target_arch = "wasm32")]
fn write(key: &str, json: &str) -> Result<(), String> {
    storage()?
        .set_item(key, json)
        .map_err(|error| format!("{error:?}"))
}

#[cfg(not(target_arch = "wasm32"))]
fn path(key: &str) -> Result<std::path::PathBuf, String> {
    let home = std::env::home_dir().ok_or("Home directory is unavailable")?;
    Ok(home.join(".tab-audio").join(format!("{key}.json")))
}

#[cfg(not(target_arch = "wasm32"))]
fn read(key: &str) -> Result<Option<String>, String> {
    match std::fs::read_to_string(path(key)?) {
        Ok(json) => Ok(Some(json)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.to_string()),
    }
}

#[cfg(not(target_arch = "wasm32"))]
fn write(key: &str, json: &str) -> Result<(), String> {
    let path = path(key)?;
    std::fs::create_dir_all(path.parent().expect("save directory"))
        .map_err(|error| error.to_string())?;
    let staging = path.with_extension(format!("{}.tmp", std::process::id()));
    let result = std::fs::write(&staging, json).and_then(|()| std::fs::rename(&staging, path));
    if result.is_err() {
        let _ = std::fs::remove_file(staging);
    }
    result.map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::edit::Kind;

    fn with_cut() -> Checkpoint {
        Checkpoint {
            reviews: Vec::new(),
            manual: vec![Cut {
                start: 2.0,
                end: 3.0,
            }],
            codec: Codec::Crossfade,
            typing: Vec::new(),
            aligned_words: Vec::new(),
        }
    }

    #[test]
    fn uncut_wav_export_keeps_recording_save_identity() {
        let audio = Audio::mono(vec![-1.0, 0.123_456_7, -0.987_654_3, 1.0], 48_000);
        let mut wav = std::io::Cursor::new(Vec::new());
        crate::audio::Plan::build(&audio, &[], &[])
            .write(&audio, &mut wav)
            .unwrap();
        wav.set_position(0);
        let reimported = Audio::read(wav).unwrap();
        assert_ne!(key(&audio), key(&reimported));
        assert_eq!(browser_key(&audio), browser_key(&reimported));
    }

    #[test]
    fn saves_dirty_edits_and_compares_undo_to_the_saved_checkpoint() {
        let clean = Checkpoint::default();
        let edited = with_cut();
        let mut save = Save::new(clean.clone());
        save.request(clean.clone());
        assert!(matches!(save.state, State::Clean));
        save.edited(&edited);
        assert!(matches!(save.state, State::Dirty));
        save.request(edited.clone());
        assert!(matches!(save.state, State::Saving(_)));
        save.finish(&edited, |snapshot| {
            assert_eq!(*snapshot, edited);
            Ok(())
        });
        assert!(matches!(save.state, State::Saved));
        save.edited(&clean);
        assert!(matches!(save.state, State::Dirty));
        save.edited(&edited);
        assert!(matches!(save.state, State::Clean));
    }

    #[test]
    fn a_failed_save_can_retry_and_does_not_mark_newer_edits_saved() {
        let original = Checkpoint::default();
        let edited = with_cut();
        let mut save = Save::new(original.clone());
        save.edited(&edited);
        save.request(edited.clone());
        save.finish(&edited, |_| Err("storage unavailable".into()));
        assert!(matches!(&save.state, State::Failed(error) if error == "storage unavailable"));
        save.request(edited.clone());
        save.edited(&original);
        save.finish(&original, |snapshot| {
            assert_eq!(*snapshot, edited);
            Ok(())
        });
        assert!(matches!(save.state, State::Dirty));
    }

    #[test]
    fn restores_review_decisions_and_applied_agent_cuts() {
        let cut = Cut {
            start: 2.0,
            end: 3.0,
        };
        let suggestions = [
            Suggestion {
                takes: None,
                kind: Kind::Filler,
                cut,
            },
            Suggestion {
                takes: None,
                kind: Kind::Agent,
                cut,
            },
        ];
        let mut session = Session::new(suggestions.len());
        session.decide(Decision::Skipped);
        session.decide(Decision::Accepted);
        let snapshot = Checkpoint::capture(&session, &suggestions, 1, Codec::Crossfade, |_| None);
        let json = serde_json::to_string(&snapshot).unwrap();
        let snapshot: Checkpoint = serde_json::from_str(&json).unwrap();
        let mut reopened = Session::new(1);
        let audio = Audio::demo().unwrap();
        snapshot
            .restore(
                &mut reopened,
                &audio,
                &suggestions[..1],
                &mut BTreeMap::new(),
            )
            .unwrap();
        assert_eq!(reopened.decisions, [Decision::Skipped]);
        assert_eq!(reopened.manual, [cut]);
        assert_eq!(reopened.focus, None);
        assert!(!reopened.undo());
    }

    #[test]
    fn reopening_audio_without_a_transcript_keeps_accepted_cuts() {
        let cut = Cut {
            start: 2.0,
            end: 3.0,
        };
        let other_cut = Cut {
            start: 3.0,
            end: 4.0,
        };
        let suggestions = [
            Suggestion {
                takes: None,
                kind: Kind::Filler,
                cut,
            },
            Suggestion {
                takes: None,
                kind: Kind::Pause,
                cut: other_cut,
            },
        ];
        let mut session = Session::new(suggestions.len());
        session.decide(Decision::Accepted);
        session.decide(Decision::Skipped);
        session.add_manual(other_cut);
        let snapshot = Checkpoint::capture(
            &session,
            &suggestions,
            suggestions.len(),
            Codec::Crossfade,
            |_| None,
        );
        let audio = Audio::demo().unwrap();
        let mut reopened = Session::new(0);
        snapshot
            .restore(&mut reopened, &audio, &[], &mut BTreeMap::new())
            .unwrap();
        assert_eq!(reopened.manual, [other_cut, cut]);
        assert!(reopened.decisions.is_empty());
    }

    #[test]
    fn checkpoints_preserve_supported_engines_and_decode_unknown_engines_as_crossfade() {
        let json = |codec| format!(r#"{{"reviews":[],"manual":[],"codec":"{codec}"}}"#);
        let read = |codec| {
            serde_json::from_str::<Checkpoint>(&json(codec))
                .unwrap()
                .codec
        };
        assert_eq!(read("unknown"), Codec::Crossfade);
        #[cfg(not(target_arch = "wasm32"))]
        {
            let checkpoint =
                Checkpoint::capture(&Session::new(0), &[], 0, Codec::SpeechTokenizer, |_| None);
            assert_eq!(
                serde_json::to_string(&checkpoint).unwrap(),
                json("speechtokenizer")
            );
            assert_eq!(read("speechtokenizer"), Codec::SpeechTokenizer);
        }
        #[cfg(target_arch = "wasm32")]
        assert_eq!(read("speechtokenizer"), Codec::Crossfade);
    }
}
