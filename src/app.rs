#[cfg(not(target_arch = "wasm32"))]
use crate::codec;
use crate::{
    agent,
    audio::{Audio, Join, Plan},
    codec::{Codec, TokenTrack},
    decision_model::DecisionModel,
    edit::{Cut, Kind, Suggestion, Word},
    feedback::{self, Action, Dataset, Source},
    infill::{Clip, Proposal, Timeline},
    input,
    playback::{self, Transport},
    save::{self, Checkpoint, Save},
    session::{Change, Decision, Session},
    transcript::{self, Cursor},
};
use eframe::egui::{
    self, Align, Color32, Context, Frame, Key, Layout, Margin, Modifiers, RichText, Sense, Stroke,
    Ui, pos2, vec2,
};
#[cfg(not(target_arch = "wasm32"))]
use std::fs::File;
#[cfg(all(not(target_arch = "wasm32"), feature = "fish"))]
use std::io::Write;
use std::{
    collections::BTreeMap,
    ops::Range,
    sync::{Arc, Mutex, mpsc},
    time::Duration,
};

pub mod bridge;
#[cfg(target_arch = "wasm32")]
pub mod browser;

const BG: Color32 = Color32::from_rgb(20, 18, 24);
const SURFACE: Color32 = Color32::from_rgb(33, 31, 38);
const BORDER: Color32 = Color32::from_rgb(73, 69, 79);
const TEXT: Color32 = Color32::from_rgb(230, 224, 233);
const MUTED: Color32 = Color32::from_rgb(202, 196, 208);
const VIOLET: Color32 = Color32::from_rgb(208, 188, 255);
const MINT: Color32 = Color32::from_rgb(168, 213, 186);
const GHOST: Color32 = Color32::from_rgb(79, 55, 107);
const PRIMARY_INK: Color32 = Color32::from_rgb(56, 30, 114);
const SUCCESS_INK: Color32 = Color32::from_rgb(16, 43, 29);
const ERROR: Color32 = Color32::from_rgb(242, 184, 181);
const WARNING: Color32 = Color32::from_rgb(241, 197, 131);
const REMOVAL: Color32 = ERROR;
const REMOVAL_BG: Color32 = Color32::from_rgb(94, 49, 54);
const REPLACEMENT_BG: Color32 = Color32::from_rgb(36, 67, 57);
const ACTION_BLUE: Color32 = Color32::from_rgb(61, 165, 216);
const SUGGESTION_DELAY: Duration = Duration::from_millis(450);
const SUGGESTION_IDLE: Duration = Duration::from_secs(1);
const SUGGESTION_SNOOZE: Duration = Duration::from_secs(300);
const COMPLETION_DELAY: Duration = Duration::from_millis(300);
const WAVEFORM_BUCKETS: usize = 220;

fn waveform_boundary(frames: usize, bucket: usize) -> usize {
    (frames / WAVEFORM_BUCKETS) * bucket + (frames % WAVEFORM_BUCKETS) * bucket / WAVEFORM_BUCKETS
}

fn waveform_peaks(audio: &Audio) -> Vec<f32> {
    (0..WAVEFORM_BUCKETS)
        .map(|i| {
            let start = waveform_boundary(audio.frames.len(), i);
            let end = waveform_boundary(audio.frames.len(), i + 1);
            audio.frames[start..end]
                .iter()
                .fold(0.0_f32, |max, f| max.max(f[0].abs().max(f[1].abs())))
        })
        .collect()
}

fn align_restored_typing(proposals: &mut [Proposal], audio: &Audio, words: &[Word]) {
    for proposal in proposals {
        let at = audio.at(proposal.at);
        proposal.boundary = words.partition_point(|word| audio.at(word.start) < at);
    }
}

struct ReviewedEdit {
    #[cfg(not(target_arch = "wasm32"))]
    codec: Codec,
    retake: bool,
    edit: agent::Edit,
    planner: &'static str,
    proposal_id: u64,
}

struct Candidate {
    proposal_id: u64,
    source: Source,
    kind: Kind,
    agent: Option<(&'static str, bool)>,
}

struct Typing {
    range: std::ops::Range<usize>,
    visible: std::ops::Range<usize>,
    trailing: bool,
    text: String,
    initialize_caret: bool,
    completion: Option<String>,
    complete_after: Option<f64>,
}

enum SuggestionAction {
    GoToOrAccept,
    Reject,
    ToggleCollapsed,
    Snooze,
    Resume,
    Feedback,
}

struct SuggestionFeedback {
    proposal_id: u64,
    edit: feedback::Edit,
    note: String,
    error: Option<String>,
}

fn sentence_range(words: &[Word], start: usize, end: usize) -> Range<usize> {
    let boundary = |word: &Word| {
        word.text
            .trim_end_matches(['"', '\'', '”', '’', ')'])
            .ends_with(['.', '?', '!', '。', '？', '！'])
    };
    let first = (0..start)
        .rev()
        .take_while(|&i| words[i].paragraph == words[start].paragraph && !boundary(&words[i]))
        .last()
        .unwrap_or(start);
    let last = (end..words.len())
        .take_while(|&i| words[i].paragraph == words[end].paragraph)
        .find(|&i| boundary(&words[i]))
        .unwrap_or_else(|| {
            end + words[end..]
                .iter()
                .take_while(|word| word.paragraph == words[end].paragraph)
                .count()
                - 1
        });
    first..last + 1
}

fn predict_suffix(words: &[Word], text: &str) -> Option<String> {
    let mut typed = text.split_whitespace().rev();
    let prefix = typed.next()?;
    let normalize = |word: &str| {
        word.trim_matches(|c: char| !c.is_alphanumeric())
            .to_lowercase()
    };
    let prefix = normalize(prefix);
    if prefix.is_empty() {
        return None;
    }
    let boundary = text.ends_with(char::is_whitespace);
    let (index, exact) = words
        .iter()
        .enumerate()
        .filter_map(|(i, word)| {
            let candidate = normalize(&word.text);
            let exact = candidate == prefix;
            if (boundary && !exact) || !candidate.starts_with(&prefix) {
                return None;
            }
            let context = typed
                .clone()
                .zip(words[..i].iter().rev())
                .take_while(|(a, b)| normalize(a) == normalize(&b.text))
                .count();
            (!exact
                || words
                    .get(i + 1)
                    .is_some_and(|next| next.paragraph == word.paragraph))
            .then_some((i, exact, context))
        })
        .max_by_key(|&(i, exact, context)| (context, exact, std::cmp::Reverse(i)))
        .map(|(i, exact, _)| (i, exact))?;
    let word = &words[index];
    let trailing = if exact {
        ""
    } else {
        let candidate = word.text.trim_start_matches(|c: char| !c.is_alphanumeric());
        let (offset, _) = candidate.char_indices().nth(prefix.chars().count())?;
        &candidate[offset..]
    };
    let next = words[index + 1..]
        .iter()
        .take_while(|next| next.paragraph == word.paragraph)
        .take(3)
        .map(|next| next.text.as_str())
        .collect::<Vec<_>>()
        .join(" ");
    let separator = if next.is_empty() || boundary { "" } else { " " };
    Some(format!("{trailing}{separator}{next}"))
}

fn fitting_completion(suffix: &str, fits: impl Fn(&str) -> bool) -> Option<&str> {
    std::iter::once(suffix.len())
        .chain(
            suffix
                .char_indices()
                .rev()
                .filter_map(|(i, ch)| ch.is_whitespace().then_some(i)),
        )
        .map(|end| suffix[..end].trim_end())
        .find(|candidate| !candidate.is_empty() && fits(candidate))
}

fn typing_field(ui: &mut Ui, typing: &mut Typing, words: &[Word]) {
    let id = ui.make_persistent_id("transcript-typing");
    if std::mem::take(&mut typing.initialize_caret) {
        let mut state = egui::text_edit::TextEditState::default();
        state
            .cursor
            .set_char_range(Some(egui::text::CCursorRange::one(
                egui::text::CCursor::new(typing.text.chars().count()),
            )));
        state.store(ui.ctx(), id);
    }
    ui.memory_mut(|memory| memory.request_focus(id));
    let output = egui::TextEdit::singleline(&mut typing.text)
        .id(id)
        .desired_width(ui.available_width().clamp(180.0, 340.0))
        .text_color(VIOLET)
        .hint_text("Delete selected text")
        .show(ui);
    let response = output.response;
    if response.gained_focus() {
        response.scroll_to_me(None);
    }
    let now = ui.input(|i| i.time);
    if response.changed() {
        typing.completion = None;
        typing.complete_after = Some(now + COMPLETION_DELAY.as_secs_f64());
    }
    let caret = output
        .cursor_range
        .filter(|range| range.is_empty() && range.primary.index == typing.text.chars().count());
    if caret.is_none() {
        typing.completion = None;
    }
    if let Some(after) = typing.complete_after {
        if now >= after {
            typing.complete_after = None;
            typing.completion = caret.and_then(|_| predict_suffix(words, &typing.text));
        } else {
            ui.ctx()
                .request_repaint_after(Duration::from_secs_f64(after - now));
        }
    }
    if let Some((cursor, suffix)) = caret.zip(typing.completion.take()) {
        let pos = output.galley_pos + output.galley.pos_from_cursor(cursor.primary).min.to_vec2();
        let painter = ui.painter().with_clip_rect(response.rect);
        let format = egui::TextFormat {
            color: MUTED,
            italics: true,
            ..Default::default()
        };
        let layout = |text: &str| {
            painter.layout_job(egui::text::LayoutJob::single_section(
                text.to_owned(),
                format.clone(),
            ))
        };
        if let Some(visible) = fitting_completion(&suffix, |text| {
            pos.x + layout(text).size().x <= painter.clip_rect().right()
        }) {
            let galley = layout(visible);
            let size = galley.size();
            painter.galley(pos, galley, MUTED);
            painter.extend(egui::Shape::dashed_line(
                &[
                    pos2(pos.x, pos.y + size.y),
                    pos2(pos.x + size.x, pos.y + size.y),
                ],
                Stroke::new(1.0_f32, MUTED),
                1.0,
                2.0,
            ));
            typing.completion = Some(visible.to_owned());
        }
    }
    ui.label(
        RichText::new(if typing.completion.is_some() {
            "Tab complete · Esc dismiss"
        } else {
            "Tab apply · Esc skip"
        })
        .size(11.0)
        .color(VIOLET),
    );
}

fn prioritize_agent_reviews(
    session: &mut Session,
    index: usize,
    is_agent: impl Fn(&usize) -> bool,
) {
    if is_agent(&index) {
        let next = session.pending_from(index).find(is_agent);
        if let Some(next) = next {
            session.focus = Some(next);
        }
    }
}

#[cfg(not(target_arch = "wasm32"))]
fn clear_stale_agent_edits(
    codec: Codec,
    suggestions: &[Suggestion],
    session: &mut Session,
    reviews: &mut BTreeMap<usize, ReviewedEdit>,
    preserve_redo: bool,
) -> (bool, bool) {
    let mut stale = false;
    let mut clear_redo = false;
    reviews.retain(|&index, review| {
        if review.codec == codec || session.decisions[index] != Decision::Pending {
            return true;
        }
        stale = true;
        let redo = preserve_redo && session.can_redo_decision(index);
        if suggestions[index].kind == Kind::Agent {
            session.decisions[index] = Decision::Skipped;
            return redo;
        }
        clear_redo |= redo && review.retake && suggestions[index].cut != review.edit.cut;
        false
    });
    if let Some(index) = session.focus
        && session.decisions[index] != Decision::Pending
    {
        let next = session.pending_from(index).next();
        session.focus = next;
    }
    (stale, clear_redo)
}

#[derive(Debug, PartialEq, Eq)]
enum Shortcut {
    Previous,
    Accept,
    Skip,
    Undo,
    Redo,
    Play,
    Delete,
    Backspace,
    SelectAll,
    Copy,
    Cut,
    Save,
    Move(Key, bool, bool),
    Agent,
    Rewrite,
}

impl Shortcut {
    fn from_event(event: &egui::Event) -> Option<(Self, bool)> {
        match event {
            egui::Event::Copy => return Some((Self::Copy, false)),
            egui::Event::Cut => return Some((Self::Cut, false)),
            _ => {}
        }
        let egui::Event::Key {
            key,
            modifiers,
            pressed: true,
            repeat,
            ..
        } = event
        else {
            return None;
        };
        let action = match key {
            Key::Tab if modifiers.matches_exact(Modifiers::SHIFT) => Self::Previous,
            Key::Tab if modifiers.is_none() => Self::Accept,
            Key::Escape if modifiers.is_none() => Self::Skip,
            Key::Z if modifiers.matches_exact(Modifiers::COMMAND.plus(Modifiers::SHIFT)) => {
                Self::Redo
            }
            Key::Z if modifiers.matches_exact(Modifiers::COMMAND) => Self::Undo,
            Key::Y if modifiers.matches_exact(Modifiers::COMMAND) => Self::Redo,
            Key::A if modifiers.matches_exact(Modifiers::COMMAND) => Self::SelectAll,
            #[cfg(target_arch = "wasm32")]
            Key::X if modifiers.matches_exact(Modifiers::COMMAND) => Self::Cut,
            Key::I if modifiers.matches_exact(Modifiers::COMMAND) => Self::Agent,
            Key::Period if modifiers.matches_exact(Modifiers::COMMAND) => Self::Rewrite,
            Key::S if modifiers.matches_exact(Modifiers::COMMAND) => Self::Save,
            Key::Space if modifiers.is_none() => Self::Play,
            Key::Delete if modifiers.is_none() => Self::Delete,
            Key::Backspace if modifiers.is_none() => Self::Backspace,
            Key::ArrowLeft
            | Key::ArrowRight
            | Key::ArrowUp
            | Key::ArrowDown
            | Key::Home
            | Key::End
                if !modifiers.alt =>
            {
                Self::Move(*key, modifiers.shift, modifiers.command || modifiers.ctrl)
            }
            _ => return None,
        };
        Some((action, *repeat))
    }

    fn consume(events: &mut Vec<egui::Event>) -> Vec<Self> {
        let mut actions = Vec::new();
        events.retain(|event| {
            if let Some((action, repeat)) = Self::from_event(event) {
                if !repeat || matches!(action, Self::Move(..) | Self::Delete | Self::Backspace) {
                    actions.push(action);
                }
                false
            } else {
                true
            }
        });
        actions
    }
}

#[derive(Default)]
enum AudioInput {
    #[default]
    Idle,
    Pending(input::Job, AudioAction),
    Recording(input::Recorder),
}

#[derive(Clone, Copy)]
enum AudioAction {
    Import,
    Start,
    Finish,
}

impl AudioAction {
    fn label(self) -> &'static str {
        match self {
            Self::Import => "Import audio",
            Self::Start => "Start recording",
            Self::Finish => "Finish recording",
        }
    }
}

pub struct Editor {
    audio: Arc<Audio>,
    words: Vec<Word>,
    aligned: bool,
    suggestions: Vec<Suggestion>,
    session: Session,
    suggestion_after: Option<f64>,
    #[cfg(not(target_arch = "wasm32"))]
    wall_clock: Option<std::time::Instant>,
    suggestion_spot: Option<usize>,
    suggestion_idle_until: Option<f64>,
    suggestion_ready: bool,
    suggestion_visible: Option<usize>,
    jump_suggestion: Option<usize>,
    suggestion_snoozed_until: Option<f64>,
    suggestion_collapsed: bool,
    suggestion_menu: Option<usize>,
    suggestion_feedback: Option<SuggestionFeedback>,
    save: Save,
    save_key: String,
    feedback: Dataset,
    decision_model: DecisionModel,
    detector_proposals: Vec<u64>,
    pending_reviews: Vec<usize>,
    title: String,
    transport: Arc<Mutex<Transport>>,
    stream: Option<cpal::Stream>,
    status: String,
    source_input: AudioInput,
    source_error: Option<String>,
    cursor: Cursor,
    typing: Option<Typing>,
    typing_proposals: Vec<Proposal>,
    transcript_words: Vec<Word>,
    transcript_sources: Vec<Option<usize>>,
    timeline: Option<Arc<Timeline>>,
    #[cfg(target_arch = "wasm32")]
    speech: Option<(usize, mpsc::Receiver<bool>)>,
    drag_selecting: bool,
    reveal_caret: bool,
    word_rects: Vec<(usize, egui::Rect)>,
    peaks: Vec<f32>,
    cache: Vec<Arc<Join>>,
    #[cfg(not(target_arch = "wasm32"))]
    prepare: mpsc::Sender<Vec<Cut>>,
    #[cfg(not(target_arch = "wasm32"))]
    prepared: mpsc::Receiver<Vec<Arc<Join>>>,
    codec: Codec,
    #[cfg(not(target_arch = "wasm32"))]
    codec_worker: codec::Worker,
    codec_track: Option<Arc<TokenTrack>>,
    #[cfg(not(target_arch = "wasm32"))]
    codec_revision: u64,
    #[cfg(not(target_arch = "wasm32"))]
    restoring_codec: bool,
    codec_busy: bool,
    #[cfg(not(target_arch = "wasm32"))]
    pending_audition: Option<Cut>,
    token_anchor: Option<f64>,
    token_selection: Option<(usize, usize)>,
    prompt: Option<String>,
    modify_scope: Option<Range<usize>>,
    open_rewrite: bool,
    rewrite_scope: Option<Range<usize>>,
    rewrite_modify_button: Option<egui::Id>,
    prompt_error: Option<&'static str>,
    focus_prompt: bool,
    #[cfg(not(target_arch = "wasm32"))]
    edit_revision: u64,
    #[cfg(not(target_arch = "wasm32"))]
    agent_job: Option<(u64, mpsc::Receiver<Result<agent::Review, String>>)>,
    agent_edits: BTreeMap<usize, ReviewedEdit>,
    restored_retake_cuts: BTreeMap<usize, Cut>,
    #[cfg(all(not(target_arch = "wasm32"), feature = "whisper"))]
    whisper_model: Option<std::path::PathBuf>,
    #[cfg(all(not(target_arch = "wasm32"), feature = "fish"))]
    fish: Option<mpsc::Receiver<Result<(), String>>>,
}

impl Editor {
    pub fn new(
        ctx: &Context,
        audio: Arc<Audio>,
        words: Vec<Word>,
        mut suggestions: Vec<Suggestion>,
        title: String,
        #[cfg(target_arch = "wasm32")] restore: bool,
        #[cfg(not(target_arch = "wasm32"))] bundled: bool,
        #[cfg(all(not(target_arch = "wasm32"), feature = "whisper"))] whisper_model: Option<
            std::path::PathBuf,
        >,
    ) -> Self {
        let mut visuals = egui::Visuals::dark();
        visuals.panel_fill = BG;
        visuals.override_text_color = Some(TEXT);
        visuals.window_fill = SURFACE;
        visuals.extreme_bg_color = BG;
        visuals.window_corner_radius = 20.into();
        for (widget, fill, outline) in [
            (&mut visuals.widgets.inactive, SURFACE, BORDER),
            (&mut visuals.widgets.hovered, GHOST, VIOLET),
            (&mut visuals.widgets.active, GHOST, VIOLET),
            (&mut visuals.widgets.open, GHOST, VIOLET),
        ] {
            widget.bg_fill = fill;
            widget.weak_bg_fill = fill;
            widget.bg_stroke = Stroke::new(1.0_f32, outline);
            widget.corner_radius = 16.into();
            widget.expansion = 0.0;
        }
        visuals.selection.bg_fill = GHOST;
        visuals.selection.stroke = Stroke::new(1.0_f32, VIOLET);
        ctx.set_visuals(visuals);
        ctx.style_mut(|style| {
            style.spacing.button_padding = vec2(12.0, 5.0);
            style.spacing.interact_size.y = 26.0;
        });
        let transport = Arc::new(Mutex::new(Transport {
            timeline: None,
            #[cfg(target_arch = "wasm32")]
            speech: None,
            plan: Plan(vec![]),
            decoded: None,
            position: 0.0,
            last_played: None,
            playing: false,
            stop: None,
            scrub: None,
        }));
        #[cfg(not(target_arch = "wasm32"))]
        let (stream, status) = match playback::start(&audio, &transport) {
            Ok(stream) => (Some(stream), String::new()),
            Err(error) => (None, format!("Audio output unavailable: {error}")),
        };
        #[cfg(target_arch = "wasm32")]
        let (stream, status) = (None, String::new());
        #[cfg(not(target_arch = "wasm32"))]
        let (prepare, prepared) = {
            let (prepare, jobs) = mpsc::channel::<Vec<Cut>>();
            let (results, prepared) = mpsc::channel();
            let worker_audio = audio.clone();
            let ctx = ctx.clone();
            std::thread::spawn(move || {
                while let Ok(request) = jobs.recv() {
                    let request = jobs.try_iter().last().unwrap_or(request);
                    let joins = request
                        .into_iter()
                        .flat_map(|cut| Plan::build(&worker_audio, &[cut], &[]).0)
                        .collect();
                    if results.send(joins).is_err() {
                        break;
                    }
                    ctx.request_repaint();
                }
            });
            (prepare, prepared)
        };
        let peaks = waveform_peaks(&audio);
        let save_key = save::key(&audio);
        #[cfg(not(target_arch = "wasm32"))]
        let (mut save_key, checkpoint) = {
            let key = save::browser_key(&audio);
            match save::load(&key) {
                Ok(None) => {
                    let checkpoint = save::load(&save_key);
                    (save_key, checkpoint)
                }
                checkpoint => (key, checkpoint),
            }
        };
        #[cfg(target_arch = "wasm32")]
        let (mut save_key, checkpoint) = if restore {
            let key = save::browser_key(&audio);
            match save::load(&key) {
                Ok(None) => {
                    let checkpoint = save::load(&save_key);
                    (save_key, checkpoint)
                }
                checkpoint => (key, checkpoint),
            }
        } else {
            (save_key, Ok(None))
        };
        let mut words = words;
        let mut aligned = false;
        if let Ok(Some(checkpoint)) = &checkpoint
            && words.is_empty()
            && !checkpoint.aligned_words.is_empty()
            && crate::edit::validate(&checkpoint.aligned_words, audio.duration()).is_ok()
        {
            words.clone_from(&checkpoint.aligned_words);
            suggestions.extend(crate::edit::retake_suggestions(&words));
            aligned = true;
            save_key = save::browser_key(&audio);
        }
        let detector_count = suggestions.len();
        let mut session = Session::new(detector_count);
        let mut restored_retake_cuts = BTreeMap::new();
        let restored = checkpoint.and_then(|checkpoint| match checkpoint {
            Some(checkpoint) => checkpoint
                .restore(
                    &mut session,
                    &audio,
                    &suggestions,
                    &mut restored_retake_cuts,
                )
                .map(|typing| Some((checkpoint.codec, typing))),
            None => Ok(None),
        });
        let codec = restored
            .as_ref()
            .ok()
            .and_then(|state| state.as_ref().map(|(codec, _)| *codec))
            .filter(|codec| codec.available())
            .unwrap_or_default();
        let mut typing_proposals = restored
            .as_ref()
            .ok()
            .and_then(|state| state.as_ref())
            .map_or_else(Vec::new, |(_, typing)| typing.clone());
        align_restored_typing(&mut typing_proposals, &audio, &words);
        let mut saved = Checkpoint::capture(&session, &suggestions, detector_count, codec, |i| {
            restored_retake_cuts.get(&i).copied()
        })
        .with_typing(typing_proposals.iter().enumerate());
        if aligned {
            saved.aligned_words.clone_from(&words);
        }
        let save = Save::new(saved);
        #[cfg(not(target_arch = "wasm32"))]
        let codec_worker = codec::Worker::start(audio.clone(), bundled, ctx.clone());
        let mut editor = Self {
            audio,
            transcript_sources: (0..words.len()).map(Some).collect(),
            transcript_words: words.clone(),
            words,
            aligned,
            suggestions,
            session,
            suggestion_after: None,
            #[cfg(not(target_arch = "wasm32"))]
            wall_clock: None,
            suggestion_spot: None,
            suggestion_idle_until: None,
            suggestion_ready: false,
            suggestion_visible: None,
            jump_suggestion: None,
            suggestion_snoozed_until: None,
            suggestion_collapsed: false,
            suggestion_menu: None,
            suggestion_feedback: None,
            save,
            save_key,
            feedback: Dataset::new(),
            #[cfg(not(test))]
            decision_model: DecisionModel::load(),
            #[cfg(test)]
            decision_model: DecisionModel::default(),
            detector_proposals: Vec::new(),
            pending_reviews: Vec::new(),
            title,
            transport,
            stream,
            status,
            source_input: AudioInput::Idle,
            source_error: None,
            cursor: Cursor::default(),
            typing: None,
            typing_proposals,
            timeline: None,
            #[cfg(target_arch = "wasm32")]
            speech: None,
            drag_selecting: false,
            reveal_caret: false,
            word_rects: Vec::new(),
            peaks,
            cache: Vec::new(),
            #[cfg(not(target_arch = "wasm32"))]
            prepare,
            #[cfg(not(target_arch = "wasm32"))]
            prepared,
            codec,
            #[cfg(not(target_arch = "wasm32"))]
            codec_worker,
            codec_track: None,
            #[cfg(not(target_arch = "wasm32"))]
            codec_revision: 0,
            #[cfg(not(target_arch = "wasm32"))]
            restoring_codec: codec != Codec::Crossfade,
            codec_busy: false,
            #[cfg(not(target_arch = "wasm32"))]
            pending_audition: None,
            token_anchor: None,
            token_selection: None,
            prompt: None,
            modify_scope: None,
            open_rewrite: false,
            rewrite_scope: None,
            rewrite_modify_button: None,
            prompt_error: None,
            focus_prompt: false,
            #[cfg(not(target_arch = "wasm32"))]
            edit_revision: 0,
            #[cfg(not(target_arch = "wasm32"))]
            agent_job: None,
            agent_edits: BTreeMap::new(),
            restored_retake_cuts,
            #[cfg(all(not(target_arch = "wasm32"), feature = "whisper"))]
            whisper_model,
            #[cfg(all(not(target_arch = "wasm32"), feature = "fish"))]
            fish: None,
        };
        editor.register_detector_proposals();
        match restored {
            Ok(Some((saved_codec, _))) => {
                if saved_codec != codec {
                    editor.status =
                        format!("Saved engine {saved_codec} unavailable; using {codec}");
                }
                editor.update_plan(None);
            }
            Ok(None) => {}
            Err(error) => editor.status = format!("Could not restore saved edits: {error}"),
        }
        editor.refresh_reviews();
        editor.session.focus = editor.pending_reviews.first().copied();
        editor.queue();
        editor
    }

    fn register_detector_proposals(&mut self) {
        for &suggestion in &self.suggestions[self.detector_proposals.len()..] {
            let edit = self.feedback_edit(
                suggestion.cut,
                Source::Detector,
                Some(suggestion.kind),
                None,
            );
            self.detector_proposals.push(self.feedback.suggest(edit));
        }
    }

    fn poll_source(&mut self, ctx: &Context) {
        #[cfg(target_arch = "wasm32")]
        if matches!(&self.source_input, AudioInput::Recording(recorder) if recorder.ended()) {
            self.change_source(ctx, AudioAction::Finish);
        }
        let AudioInput::Pending(job, action) = &self.source_input else {
            return;
        };
        let result = match job.try_recv() {
            Ok(result) => result,
            Err(mpsc::TryRecvError::Empty) => return,
            Err(mpsc::TryRecvError::Disconnected) => {
                Err("Audio input stopped unexpectedly.".into())
            }
        };
        let label = action.label();
        self.source_input = AudioInput::Idle;
        match result {
            Ok(input::Event::Cancelled) => {}
            Ok(input::Event::Recording(recorder)) => {
                self.source_input = AudioInput::Recording(recorder);
            }
            Ok(input::Event::Ready(take)) => {
                drop(self.stream.take());
                *self = Self::new(
                    ctx,
                    Arc::new(take.audio),
                    Vec::new(),
                    Vec::new(),
                    take.title,
                    #[cfg(target_arch = "wasm32")]
                    true,
                    #[cfg(not(target_arch = "wasm32"))]
                    false,
                    #[cfg(all(not(target_arch = "wasm32"), feature = "whisper"))]
                    self.whisper_model.clone(),
                );
            }
            Err(error) => self.source_error = Some(format!("{label}: {error}")),
        }
    }

    fn change_source(&mut self, ctx: &Context, action: AudioAction) {
        match action {
            AudioAction::Import if matches!(self.source_input, AudioInput::Idle) => {
                self.source_error = None;
                self.source_input = AudioInput::Pending(input::import(ctx), action);
            }
            AudioAction::Start if matches!(self.source_input, AudioInput::Idle) => {
                let mut transport = self.transport.lock().unwrap();
                transport.playing = false;
                transport.scrub = None;
                drop(transport);
                self.source_error = None;
                self.source_input = AudioInput::Pending(input::record(ctx), action);
            }
            AudioAction::Finish if matches!(self.source_input, AudioInput::Recording(_)) => {
                if let AudioInput::Recording(recorder) = std::mem::take(&mut self.source_input) {
                    self.source_input = AudioInput::Pending(recorder.finish(ctx), action);
                }
            }
            _ => {}
        }
    }

    fn source_controls(&mut self, ui: &mut Ui) {
        ui.label(caption("01  /  RECORDING", MINT));
        match &self.source_input {
            AudioInput::Idle => {
                if ui
                    .button("Import audio file")
                    .on_hover_text("Open a file in a new editing session")
                    .clicked()
                {
                    self.change_source(ui.ctx(), AudioAction::Import);
                }
                if ui
                    .button("Record voice")
                    .on_hover_text("Record from your microphone in a new editing session")
                    .clicked()
                {
                    self.change_source(ui.ctx(), AudioAction::Start);
                }
            }
            AudioInput::Recording(_) => {
                ui.label(caption("●  RECORDING", ERROR));
                if ui.button("Stop recording").clicked() {
                    self.change_source(ui.ctx(), AudioAction::Finish);
                }
            }
            AudioInput::Pending(_, action) => {
                ui.label(caption(format!("{}…", action.label()), MUTED));
            }
        }
    }

    fn queue(&self) {
        #[cfg(not(target_arch = "wasm32"))]
        if let Some(i) = self.session.focus {
            let cuts = if self.decision_model.has_feedback() {
                std::iter::once(i)
                    .chain(self.pending_reviews.iter().copied().filter(|&j| j != i))
                    .take(3)
                    .map(|i| self.review_suggestion(i).cut)
                    .collect()
            } else {
                self.session
                    .pending_from(i)
                    .take(3)
                    .map(|i| self.review_suggestion(i).cut)
                    .collect()
            };
            let _ = self.prepare.send(cuts);
        }
    }

    fn cuts(&self) -> Vec<Cut> {
        self.session
            .decisions
            .iter()
            .enumerate()
            .filter(|(_, d)| **d == Decision::Accepted)
            .map(|(i, _)| self.review_suggestion(i).cut)
            .chain(self.session.manual.iter().copied())
            .chain(self.accepted_typing().filter_map(|(_, edit)| edit.cut))
            .collect()
    }

    fn accepted_typing(&self) -> impl Iterator<Item = (usize, &Proposal)> {
        self.typing_proposals
            .iter()
            .zip(&self.session.typing)
            .enumerate()
            .filter(|(_, (_, decision))| **decision == Decision::Accepted)
            .map(|(i, (proposal, _))| (i, proposal))
    }

    fn begin_typing(&mut self, text: String) {
        let target = self.cursor.target(self.transcript_words.len());
        let visible = self
            .cursor
            .selection()
            .unwrap_or(self.cursor.caret..self.cursor.caret);
        self.stage_typing(visible, target.is_some_and(|word| word.after), text);
    }

    fn stage_typing(&mut self, visible: std::ops::Range<usize>, trailing: bool, text: String) {
        self.suggestion_spot = None;
        self.suggestion_idle_until = None;
        self.suggestion_ready = false;
        self.suggestion_menu = None;
        let mut sources = self.transcript_sources[visible.clone()]
            .iter()
            .flatten()
            .copied();
        let boundary = self.transcript_sources[visible.start..]
            .iter()
            .find_map(|i| *i)
            .unwrap_or(self.words.len());
        let range = sources.next().map_or(boundary..boundary, |first| {
            first..sources.next_back().unwrap_or(first) + 1
        });
        self.typing = Some(Typing {
            range,
            visible,
            trailing,
            text,
            initialize_caret: true,
            completion: None,
            complete_after: None,
        });
    }

    fn decide_typing(&mut self, decision: Decision) -> bool {
        let index = if let Some(Typing {
            range,
            visible,
            trailing,
            text,
            ..
        }) = self.typing.take()
        {
            let clip = Clip {
                audio: &self.audio,
                words: &self.words,
            };
            let anchor = self.timeline.as_ref().and_then(|timeline| {
                let at = |index: usize| {
                    if self.transcript_sources.get(index) != Some(&None) {
                        return None;
                    }
                    let frame = timeline.audio.at(self.transcript_words[index].start);
                    timeline
                        .inserts
                        .iter()
                        .find(|span| span.frames.start == frame)
                };
                let (span, after) = if trailing && visible.is_empty() {
                    visible
                        .start
                        .checked_sub(1)
                        .and_then(at)
                        .map(|span| (span, true))
                } else {
                    at(visible.start).map(|span| (span, false))
                }?;
                Some((span, self.typing_proposals[span.id.0].at, after))
            });
            let mut proposal = Proposal::new(&self.words, range, trailing, &text, &clip, anchor);
            proposal.removed = self
                .timeline
                .as_ref()
                .into_iter()
                .flat_map(|timeline| {
                    self.transcript_words[visible.clone()]
                        .iter()
                        .filter_map(|word| {
                            let frame = timeline.audio.at(word.start);
                            timeline
                                .inserts
                                .iter()
                                .find(|span| span.frames.start == frame)
                                .map(|span| span.id)
                        })
                })
                .collect();
            if proposal.cut.is_none() && proposal.words.is_empty() && proposal.removed.is_empty() {
                return true;
            }
            self.typing_proposals.push(proposal);
            self.typing_proposals.len() - 1
        } else {
            return false;
        };
        let proposal = &self.typing_proposals[index];
        let span = proposal.cut.unwrap_or(Cut {
            start: proposal.at,
            end: proposal.at,
        });
        let edit = self.feedback_edit(span, Source::ManualTranscript, None, None);
        let at = proposal.at;
        self.session.decide_typing(index, decision);
        self.record_feedback(
            if decision == Decision::Accepted {
                Action::Accept
            } else {
                Action::Skip
            },
            None,
            edit,
        );
        self.edits_changed();
        self.reveal_caret = true;
        self.update_plan(None);
        #[cfg(not(target_arch = "wasm32"))]
        if self.clear_stale_agent_reviews(false) {
            self.session.clear_redo();
            self.feedback.clear_redo();
            self.decision_model.clear_redo();
        }
        self.refresh_after_manual();
        let time = self
            .timeline
            .as_ref()
            .and_then(|timeline| {
                timeline
                    .inserts
                    .iter()
                    .find(|span| span.id.0 == index)
                    .map(|span| timeline.audio.time(span.frames.start))
            })
            .unwrap_or_else(|| self.source_to_timeline(at));
        self.seek(time);
        if decision == Decision::Accepted {
            let i = self
                .transcript_words
                .iter()
                .position(|word| word.start >= time)
                .unwrap_or(self.transcript_words.len());
            self.cursor.place(i, false);
        }
        self.status = if decision == Decision::Accepted {
            "Applied transcript edit".into()
        } else {
            "Skipped transcript edit".into()
        };
        true
    }

    fn valid_suggestion(&self, index: usize, cuts: &[Cut]) -> bool {
        let cut = self.display_cut(self.review_suggestion(index).cut);
        cut.end > cut.start && !cuts.iter().any(|&applied| cut.overlaps(applied))
    }

    fn refresh_suggestion(&mut self) {
        let was_ready = self.suggestion_ready;
        let previous = self.session.focus;
        self.refresh_reviews();
        self.keep_review_focus();
        if was_ready && previous != self.session.focus {
            self.suggestion_ready = false;
        }
    }

    fn inline_suggestion(&self) -> Option<usize> {
        self.session.focus.filter(|_| {
            self.suggestion_ready
                && self.suggestion_after.is_none()
                && self.suggestion_snoozed_until.is_none()
                && self.typing.is_none()
        })
    }

    fn watch_suggestion(&mut self, spot: Option<usize>, restart: bool, ctx: &Context) {
        if !restart && self.suggestion_spot == spot {
            return;
        }
        self.suggestion_spot = spot;
        self.suggestion_ready = false;
        self.suggestion_menu = None;
        self.suggestion_idle_until =
            spot.map(|_| self.suggestion_time(ctx) + SUGGESTION_IDLE.as_secs_f64());
        if spot.is_some() {
            ctx.request_repaint_after(SUGGESTION_IDLE);
        }
    }

    fn watch_caret_suggestion(&mut self, ctx: &Context) {
        let spot = self
            .cursor
            .target(self.transcript_words.len())
            .filter(|_| self.cursor.selection().is_none())
            .map(|word| word.index);
        self.watch_suggestion(spot, true, ctx);
    }

    fn watch_hover_suggestion(&mut self, spot: Option<usize>, ctx: &Context) {
        if self.inline_suggestion().is_none() {
            self.watch_suggestion(spot, false, ctx);
        }
    }

    fn delay_suggestion(&mut self, ctx: &Context) {
        self.suggestion_after = Some(self.suggestion_time(ctx) + SUGGESTION_DELAY.as_secs_f64());
        ctx.request_repaint_after(SUGGESTION_DELAY);
    }

    fn suggestion_time(
        &self,
        #[cfg_attr(target_arch = "wasm32", allow(unused_variables))] ctx: &Context,
    ) -> f64 {
        #[cfg(target_arch = "wasm32")]
        return js_sys::Date::now() / 1000.0;
        #[cfg(not(target_arch = "wasm32"))]
        if let Some(started) = self.wall_clock {
            started.elapsed().as_secs_f64()
        } else {
            ctx.input(|i| i.time)
        }
    }

    fn advance_suggestion(&mut self, now: f64, ctx: &Context) {
        if let Some(until) = self.suggestion_snoozed_until {
            if now >= until {
                self.suggestion_snoozed_until = None;
            } else {
                ctx.request_repaint_after(Duration::from_secs_f64(until - now));
            }
        }
        if let Some(after) = self.suggestion_after {
            let remaining = after - now;
            if remaining <= 0.0 {
                self.suggestion_after = None;
            } else {
                ctx.request_repaint_after(Duration::from_secs_f64(remaining));
            }
        }
        if let Some(until) = self.suggestion_idle_until {
            if now < until {
                ctx.request_repaint_after(Duration::from_secs_f64(until - now));
            } else if self.suggestion_after.is_none()
                && self.suggestion_snoozed_until.is_none()
                && self.typing.is_none()
            {
                self.suggestion_idle_until = None;
                if let Some(spot) = self.suggestion_spot {
                    self.session.focus = self
                        .pending_reviews
                        .iter()
                        .copied()
                        .filter_map(|index| {
                            self.suggestion_anchor(self.review_suggestion(index))
                                .map(|anchor| (index, anchor.abs_diff(spot)))
                        })
                        .min_by_key(|&(_, distance)| distance)
                        .map(|(index, _)| index);
                    self.suggestion_ready = self.session.focus.is_some();
                    self.queue();
                }
            }
        }
    }

    fn checkpoint(&self) -> Checkpoint {
        let mut checkpoint = Checkpoint::capture(
            &self.session,
            &self.suggestions,
            self.detector_proposals.len(),
            self.codec,
            |index| self.adjusted_retake_cut(index),
        )
        .with_typing(self.accepted_typing());
        if self.aligned {
            checkpoint.aligned_words.clone_from(&self.words);
        }
        checkpoint
    }

    fn edits_changed(&mut self) {
        self.save.edited(&self.checkpoint());
    }

    fn request_save(&mut self, ctx: &Context) {
        if self.save.can_save() {
            self.save.request(self.checkpoint());
            ctx.request_repaint();
        }
    }

    fn finish_save(&mut self) {
        if matches!(self.save.state, save::State::Saving(_)) {
            self.save.finish(&self.checkpoint(), |pending| {
                save::store(&self.save_key, pending)
            });
        }
    }

    fn save_controls(&mut self, ui: &mut Ui) {
        let shortcut = ui
            .ctx()
            .format_shortcut(&egui::KeyboardShortcut::new(Modifiers::COMMAND, Key::S));
        if ui
            .add_enabled(self.save.can_save(), egui::Button::new("Save edits"))
            .on_hover_text(shortcut)
            .clicked()
        {
            self.request_save(ui.ctx());
        }
        match &self.save.state {
            save::State::Clean => ui.label("No unsaved changes"),
            save::State::Dirty => ui.label("Unsaved changes"),
            save::State::Saving(_) => ui.label("Saving…"),
            save::State::Saved => ui.label(RichText::new("Saved").color(MINT)),
            save::State::Failed(error) => ui
                .label(RichText::new("Save failed — retry").color(Color32::LIGHT_YELLOW))
                .on_hover_text(error),
        };
    }

    fn update_plan(&mut self, audition: Option<Cut>) {
        #[cfg(not(target_arch = "wasm32"))]
        {
            self.edit_revision += 1;
        }
        let cuts = self.cuts();
        let timeline = Timeline::new(&self.audio, self.accepted_typing()).map(Arc::new);
        if timeline.is_some()
            || self.timeline.is_some()
            || self.typing_proposals.iter().any(|edit| edit.cut.is_some())
        {
            self.rebuild_timeline(timeline);
        }
        #[cfg(not(target_arch = "wasm32"))]
        if self.codec != Codec::Crossfade && self.timeline.is_none() {
            let mut t = self.transport.lock().unwrap();
            t.playing = false;
            t.scrub = None;
            t.decoded = None;
            drop(t);
            self.pending_audition = audition;
            self.codec_busy = true;
            self.send_codec(cuts);
            return;
        }
        #[cfg(not(target_arch = "wasm32"))]
        if self.timeline.is_some() {
            self.codec_revision += 1;
            self.codec_busy = false;
            self.pending_audition = None;
        }
        let plan = self.timeline.as_ref().map_or_else(
            || Plan::build(&self.audio, &cuts, &self.cache),
            |timeline| {
                Plan::build(
                    &timeline.audio,
                    &timeline.cuts(&self.audio, &cuts, !cfg!(target_arch = "wasm32")),
                    &[],
                )
            },
        );
        let mut t = self.transport.lock().unwrap();
        t.plan = plan;
        t.decoded = None;
        t.scrub = None;
        drop(t);
        if let Some(cut) = audition {
            self.audition(cut);
        }
    }

    fn rebuild_timeline(&mut self, timeline: Option<Arc<Timeline>>) {
        if self.timeline.is_some() || timeline.is_some() {
            self.peaks = waveform_peaks(
                timeline
                    .as_ref()
                    .map_or(&self.audio, |timeline| &timeline.audio),
            );
        }
        let caret_source = self
            .transcript_sources
            .get(self.cursor.caret..)
            .and_then(|tail| tail.iter().find_map(|i| *i))
            .unwrap_or(self.words.len());
        let mut words = Vec::new();
        let mut sources = Vec::new();
        for boundary in 0..=self.words.len() {
            if let Some(timeline) = &timeline {
                for span in timeline
                    .inserts
                    .iter()
                    .filter(|span| span.boundary.min(self.words.len()) == boundary)
                {
                    words.push(Word {
                        text: span.text.clone(),
                        start: timeline.audio.time(span.frames.start),
                        end: timeline.audio.time(span.frames.end),
                        paragraph: self
                            .words
                            .get(boundary)
                            .or_else(|| self.words.last())
                            .map_or(0, |word| word.paragraph),
                    });
                    sources.push(None);
                }
            }
            if let Some(word) = self.words.get(boundary) {
                if self.accepted_typing().any(|(_, edit)| {
                    edit.cut
                        .is_some_and(|cut| transcript::is_removed(word, &[cut]))
                }) {
                    continue;
                }
                let mut word = word.clone();
                if let Some(timeline) = &timeline {
                    word.start = timeline
                        .audio
                        .time(timeline.frame(self.audio.at(word.start), true));
                    word.end = timeline
                        .audio
                        .time(timeline.frame(self.audio.at(word.end), false));
                }
                words.push(word);
                sources.push(Some(boundary));
            }
        }
        self.cursor.place(
            sources
                .iter()
                .position(|&source| source == Some(caret_source))
                .unwrap_or(words.len()),
            false,
        );
        self.transcript_words = words;
        self.transcript_sources = sources;
        self.word_rects.clear();
        let mut t = self.transport.lock().unwrap();
        let frame = t.position as usize;
        let source = self
            .timeline
            .as_ref()
            .map_or(frame, |old| old.source(frame));
        t.position = timeline
            .as_ref()
            .map_or(source, |new| new.frame(source, false)) as f64;
        t.last_played = None;
        t.playing = false;
        t.stop = None;
        #[cfg(target_arch = "wasm32")]
        {
            t.speech = None;
        }
        t.timeline = timeline.clone();
        self.timeline = timeline;
    }

    fn timeline_audio(&self) -> &Audio {
        self.timeline
            .as_ref()
            .map_or(&self.audio, |timeline| &timeline.audio)
    }

    fn timeline_cuts(&self, pending: bool) -> Vec<Cut> {
        self.timeline.as_ref().map_or_else(
            || self.playback_cuts(),
            |timeline| timeline.cuts(&self.audio, &self.cuts(), pending),
        )
    }

    fn pending_span(&self, word: &Word) -> Option<usize> {
        let timeline = self.timeline.as_ref()?;
        let frame = timeline.audio.at(word.start);
        timeline
            .inserts
            .iter()
            .position(|span| span.pending && span.frames.start == frame)
    }

    fn write_timeline(
        &self,
        output: impl std::io::Write + std::io::Seek,
    ) -> Result<(), hound::Error> {
        if let Some(timeline) = &self.timeline {
            Plan::build(&timeline.audio, &self.timeline_cuts(true), &[])
                .write(&timeline.audio, output)
        } else {
            Plan::build(&self.audio, &self.cuts(), &self.cache).write(&self.audio, output)
        }
    }

    fn warn_pending_export(&mut self) {
        if let Some(timeline) = &self.timeline {
            let count = timeline.inserts.iter().filter(|span| span.pending).count();
            if count > 0 {
                self.status
                    .push_str(&format!(" · {count} pending infill word(s) omitted"));
            }
        }
    }

    #[cfg(target_arch = "wasm32")]
    fn poll_speech(&mut self, ctx: &Context) -> Option<usize> {
        let (current, playing) = {
            let t = self.transport.lock().unwrap();
            (t.speech, t.playing)
        };
        if self
            .speech
            .as_ref()
            .is_some_and(|(index, _)| Some(*index) != current)
        {
            crate::web::cancel_speech();
            self.speech = None;
        }
        let index = current?;
        let span = self.timeline.as_ref()?.inserts.get(index)?;
        let word = self
            .transcript_words
            .iter()
            .position(|word| self.pending_span(word) == Some(index))?;
        let (_, result) = self
            .speech
            .get_or_insert_with(|| (index, crate::web::speak(&span.text)));
        match result.try_recv() {
            Err(mpsc::TryRecvError::Empty) => {
                if playing && !self.drag_selecting && self.typing.is_none() {
                    self.reveal_caret |= self.cursor.follow(
                        transcript::CaretWord {
                            index: word,
                            after: false,
                        },
                        self.transcript_words.len(),
                    );
                }
                ctx.request_repaint_after(Duration::from_millis(24));
                Some(word)
            }
            result => {
                self.transport.lock().unwrap().speech = None;
                self.speech = None;
                if !matches!(result, Ok(true)) {
                    self.status = "Browser speech unavailable · word remains pending infill".into();
                }
                None
            }
        }
    }

    fn source_to_timeline(&self, time: f64) -> f64 {
        self.timeline.as_ref().map_or(time, |timeline| {
            timeline
                .audio
                .time(timeline.frame(self.audio.at(time), false))
        })
    }

    fn timeline_to_source(&self, time: f64) -> f64 {
        self.timeline.as_ref().map_or(time, |timeline| {
            self.audio.time(timeline.source(timeline.audio.at(time)))
        })
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn send_codec(&mut self, cuts: Vec<Cut>) {
        self.codec_revision += 1;
        if self
            .codec_worker
            .jobs
            .send(codec::Job {
                revision: self.codec_revision,
                codec: self.codec,
                cuts,
            })
            .is_err()
        {
            self.status = "Codec worker stopped unexpectedly".into();
            self.codec_busy = false;
        }
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn choose_codec(&mut self, codec: Codec) {
        self.codec = codec;
        self.restoring_codec = false;
        self.codec_track = None;
        self.codec_busy = false;
        self.pending_audition = None;
        self.token_selection = None;
        self.token_anchor = None;
        self.transport.lock().unwrap().playing = false;
        self.status = if codec == Codec::Crossfade {
            self.send_codec(Vec::new());
            "Crossfade preview • original PCM with short fades".into()
        } else {
            format!("Preparing {codec} token frames and preview…")
        };
        if self.clear_stale_agent_reviews(false) {
            self.session.clear_redo();
            self.feedback.clear_redo();
            self.decision_model.clear_redo();
            self.status
                .push_str(" • Pending agent reviews cleared; reopen the agent to replan.");
        }
        self.edits_changed();
        self.update_plan(None);
        self.refresh_reviews();
        self.keep_review_focus();
        self.queue();
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn clear_stale_agent_reviews(&mut self, preserve_redo: bool) -> bool {
        let (stale, clear_redo) = clear_stale_agent_edits(
            self.effective_codec(),
            &self.suggestions,
            &mut self.session,
            &mut self.agent_edits,
            preserve_redo,
        );
        if clear_redo {
            self.session.clear_redo();
            self.feedback.clear_redo();
            self.decision_model.clear_redo();
        }
        stale
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn poll_codec(&mut self) {
        while let Ok((revision, event)) = self.codec_worker.results.try_recv() {
            if revision != self.codec_revision {
                continue;
            }
            match event {
                codec::ResultEvent::Track(track) => {
                    self.codec_track = Some(track);
                    self.refresh_reviews();
                    self.keep_review_focus();
                    self.queue();
                }
                codec::ResultEvent::Ready(decoded) => {
                    self.transport.lock().unwrap().decoded = Some(decoded);
                    self.codec_busy = false;
                    self.restoring_codec = false;
                    self.status = format!(
                        "{} decoded • preview uses token frames, not fades",
                        self.codec
                    );
                    if let Some(cut) = self.pending_audition.take() {
                        self.audition(cut);
                    }
                }
                codec::ResultEvent::Error(error) => {
                    let codec = self.codec;
                    if self.restoring_codec {
                        self.choose_codec(Codec::Crossfade);
                        self.save.codec_fallback(&self.checkpoint());
                        self.status =
                            format!("Could not restore {codec}: {error} • Using Crossfade");
                    } else {
                        self.pending_audition = None;
                        self.codec_busy = false;
                        self.status = format!("{codec}: {error}");
                    }
                }
            }
        }
    }

    fn can_preview(&self) -> bool {
        self.timeline.is_some()
            || self.codec == Codec::Crossfade
            || self.transport.lock().unwrap().decoded.is_some()
    }

    fn effective_codec(&self) -> Codec {
        if self.timeline.is_some() {
            Codec::Crossfade
        } else {
            self.codec
        }
    }

    fn effective_track(&self) -> Option<&Arc<TokenTrack>> {
        if self.effective_codec() == Codec::Crossfade {
            None
        } else {
            self.codec_track.as_ref()
        }
    }

    fn seek(&self, time: f64) {
        let mut t = self.transport.lock().unwrap();
        t.position = self.timeline_audio().at(time) as f64;
        t.last_played = None;
        t.stop = None;
        t.scrub = None;
        #[cfg(target_arch = "wasm32")]
        {
            t.speech = None;
        }
    }

    fn seek_playhead(&mut self, time: f64) {
        let time = time.clamp(0.0, self.timeline_audio().duration());
        self.token_anchor = Some(self.timeline_to_source(time));
        self.token_selection = None;
        self.cursor = Cursor::default();
        self.seek(time);
        let cuts = self.timeline_cuts(false);
        if let Some(target) = transcript::seek_word(&self.transcript_words, &cuts, time) {
            self.reveal_caret = self.cursor.follow(target, self.transcript_words.len());
        }
    }

    fn playback_target(&self) -> Option<transcript::CaretWord> {
        let time = {
            let mut t = self.transport.lock().unwrap();
            if t.playing {
                t.last_played
            } else {
                t.last_played.take()
            }
        }? / f64::from(self.audio.rate);
        transcript::playback_word(&self.transcript_words, &self.timeline_cuts(true), time)
    }

    fn follow_playback(&mut self) -> Option<usize> {
        let target = self.playback_target()?;
        self.reveal_caret |= self.cursor.follow(target, self.transcript_words.len());
        (!target.after).then_some(target.index)
    }

    fn playback_cuts(&self) -> Vec<Cut> {
        self.cuts()
            .into_iter()
            .map(|cut| self.display_cut(cut))
            .collect()
    }

    fn playback_available(&self) -> bool {
        !matches!(
            self.source_input,
            AudioInput::Recording(_)
                | AudioInput::Pending(_, AudioAction::Start | AudioAction::Finish)
        ) && (cfg!(target_arch = "wasm32") || self.stream.is_some())
    }

    fn ensure_playback(&mut self) -> bool {
        if !self.playback_available() {
            return false;
        }
        #[cfg(target_arch = "wasm32")]
        if self.stream.is_none() {
            match playback::start(&self.audio, &self.transport) {
                Ok(stream) => self.stream = Some(stream),
                Err(error) => self.status = format!("Audio output unavailable: {error}"),
            }
        }
        self.stream.is_some()
    }

    fn toggle(&mut self) {
        if !self.can_preview() || !self.ensure_playback() {
            return;
        }
        let mut t = self.transport.lock().unwrap();
        if t.position >= self.timeline_audio().frames.len() as f64 {
            t.position = 0.0;
        }
        t.stop = None;
        t.scrub = None;
        #[cfg(target_arch = "wasm32")]
        {
            t.speech = None;
        }
        t.playing = !t.playing;
    }

    fn audition(&mut self, cut: Cut) {
        let playing = self.ensure_playback();
        let mut t = self.transport.lock().unwrap();
        t.position = self
            .timeline_audio()
            .at(self.source_to_timeline((cut.start - 1.0).max(0.0))) as f64;
        t.last_played = None;
        t.stop = Some(
            self.timeline_audio()
                .at(self.source_to_timeline(cut.end + 0.65)) as f64,
        );
        t.scrub = None;
        t.playing = playing;
    }

    fn feedback_edit(
        &self,
        cut: Cut,
        source: Source,
        kind: Option<Kind>,
        agent: Option<(&'static str, bool)>,
    ) -> feedback::Edit {
        let playhead = self
            .audio
            .time(self.transport.lock().unwrap().position as usize);
        self.edit_context(cut, source, kind, agent, self.cuts().len(), playhead)
    }

    fn edit_context(
        &self,
        cut: Cut,
        source: Source,
        kind: Option<Kind>,
        agent: Option<(&'static str, bool)>,
        prior_cuts: usize,
        playhead: f64,
    ) -> feedback::Edit {
        let effective_cut = self.display_cut(cut);
        feedback::Edit {
            source,
            kind,
            planner: agent.map(|(planner, _)| planner),
            seam_warning: agent.map(|(_, warning)| warning),
            requested_cut: cut,
            effective_cut,
            codec: self.effective_codec(),
            context: feedback::Context {
                recording_duration: self.audio.duration(),
                playhead,
                prior_cuts,
                transcript: feedback::TranscriptContext::new(&self.words, effective_cut),
                token_frames: self.effective_track().map(|track| track.range(cut)),
            },
        }
    }

    fn candidate(&self, index: usize) -> Option<Candidate> {
        let suggestion = self.suggestions[index];
        if let Some(review) = self.agent_edits.get(&index) {
            Some(Candidate {
                proposal_id: review.proposal_id,
                source: Source::Agent,
                kind: Kind::Agent,
                agent: Some((review.planner, review.edit.warning.is_some())),
            })
        } else {
            self.detector_proposals
                .get(index)
                .map(|&proposal_id| Candidate {
                    proposal_id,
                    source: Source::Detector,
                    kind: suggestion.kind,
                    agent: None,
                })
        }
    }

    fn adjusted_retake_cut(&self, index: usize) -> Option<Cut> {
        self.agent_edits
            .get(&index)
            .filter(|review| review.retake && review.edit.cut != self.suggestions[index].cut)
            .map(|review| review.edit.cut)
            .or_else(|| self.restored_retake_cuts.get(&index).copied())
    }

    fn review_suggestion(&self, index: usize) -> Suggestion {
        let mut suggestion = self.suggestions[index];
        if let Some(cut) = self.adjusted_retake_cut(index) {
            suggestion.cut = cut;
        }
        suggestion
    }

    fn refresh_reviews(&mut self) {
        let cuts = self.playback_cuts();
        if !self.decision_model.has_feedback() {
            self.pending_reviews = self
                .session
                .pending_from(0)
                .filter(|&index| self.valid_suggestion(index, &cuts))
                .collect();
            return;
        }
        let prior_cuts = self.cuts().len();
        let mut ranked: Vec<_> = self
            .session
            .pending_from(0)
            .filter(|&index| self.valid_suggestion(index, &cuts))
            .filter_map(|index| {
                let candidate = self.candidate(index)?;
                let edit = self.edit_context(
                    self.review_suggestion(index).cut,
                    candidate.source,
                    Some(candidate.kind),
                    candidate.agent,
                    prior_cuts,
                    0.0,
                );
                let score = self.decision_model.score(&edit);
                (candidate.agent.is_some() || !self.decision_model.should_suppress(score))
                    .then_some((index, score))
            })
            .collect();
        ranked.sort_unstable_by(|(i, a), (j, b)| b.total_cmp(a).then_with(|| i.cmp(j)));
        self.pending_reviews = ranked.into_iter().map(|(index, _)| index).collect();
    }

    fn keep_review_focus(&mut self) {
        if !self
            .session
            .focus
            .is_some_and(|i| self.pending_reviews.contains(&i))
        {
            self.session.focus = self.pending_reviews.first().copied();
        }
    }

    fn next_review(&mut self, previous: usize) {
        if self.decision_model.has_feedback() {
            self.session.focus = self
                .agent_edits
                .contains_key(&previous)
                .then(|| {
                    self.pending_reviews
                        .iter()
                        .copied()
                        .find(|i| self.agent_edits.contains_key(i))
                })
                .flatten()
                .or_else(|| self.pending_reviews.first().copied());
        } else {
            prioritize_agent_reviews(&mut self.session, previous, |i| {
                self.agent_edits.contains_key(i)
            });
            self.keep_review_focus();
        }
    }

    fn record_feedback(&mut self, action: Action, proposal_id: Option<u64>, edit: feedback::Edit) {
        self.decision_model.observe(action, &edit);
        self.feedback.record(action, proposal_id, edit);
    }

    fn refresh_after_manual(&mut self) {
        let focus = self.session.focus;
        self.refresh_reviews();
        if let Some(i) = focus {
            self.next_review(i);
        } else {
            self.keep_review_focus();
        }
        self.queue();
    }

    fn decide(&mut self, decision: Decision, ctx: &Context) {
        if self.decide_typing(decision) {
            self.refresh_suggestion();
            if decision == Decision::Accepted {
                self.delay_suggestion(ctx);
            }
            return;
        }
        self.decide_suggestion(decision, ctx);
    }

    fn decide_suggestion(&mut self, decision: Decision, ctx: &Context) {
        let Some(index) = self
            .session
            .focus
            .filter(|_| self.suggestion_after.is_none() && self.suggestion_snoozed_until.is_none())
        else {
            return;
        };
        let s = self.review_suggestion(index);
        let Some(candidate) = self.candidate(index) else {
            self.session.decisions[index] = Decision::Skipped;
            let next = self.session.pending_from(index).next();
            self.session.focus = next;
            self.refresh_reviews();
            self.next_review(index);
            self.queue();
            return;
        };
        let edit = self.feedback_edit(
            s.cut,
            candidate.source,
            Some(candidate.kind),
            candidate.agent,
        );
        self.session.decide(decision);
        self.edits_changed();
        self.record_feedback(
            if matches!(decision, Decision::Accepted | Decision::AcceptedDraft) {
                Action::Accept
            } else {
                Action::Skip
            },
            Some(candidate.proposal_id),
            edit,
        );
        let label = candidate.kind.label();
        if decision == Decision::Accepted {
            self.delay_suggestion(ctx);
            self.status = format!(
                "Applied {} • {}",
                label.to_lowercase(),
                if self.effective_codec() == Codec::Crossfade {
                    "previewing the join"
                } else {
                    "decoding token splice…"
                }
            );
            self.update_plan(Some(s.cut));
        } else if decision == Decision::AcceptedDraft {
            self.status = format!("Applied {} in the transcript", label.to_lowercase());
        } else {
            self.status = format!("Skipped {}", label.to_lowercase());
        }
        if self.cursor.active {
            self.cursor.place(self.cursor.caret, false);
        }
        self.token_selection = None;
        self.token_anchor = None;
        self.refresh_reviews();
        self.next_review(index);
        let spot = self
            .cursor
            .target(self.transcript_words.len())
            .map(|word| word.index)
            .or(self.suggestion_spot);
        self.watch_suggestion(spot, true, ctx);
        self.queue();
    }

    fn suggestion_feedback_edit(&self, index: usize) -> Option<(u64, feedback::Edit)> {
        let s = self.review_suggestion(index);
        if let Some(review) = self.agent_edits.get(&index) {
            Some((
                review.proposal_id,
                self.feedback_edit(
                    s.cut,
                    Source::Agent,
                    Some(Kind::Agent),
                    Some((review.planner, review.edit.warning.is_some())),
                ),
            ))
        } else {
            Some((
                *self.detector_proposals.get(index)?,
                self.feedback_edit(s.cut, Source::Detector, Some(s.kind), None),
            ))
        }
    }

    fn suggestion_feedback_prompt(&mut self, ctx: &Context) {
        let Some(draft) = &mut self.suggestion_feedback else {
            return;
        };
        let mut open = true;
        let mut submit = false;
        egui::Window::new("Suggestion feedback")
            .open(&mut open)
            .collapsible(false)
            .resizable(false)
            .anchor(egui::Align2::CENTER_CENTER, vec2(0.0, 0.0))
            .show(ctx, |ui| {
                ui.label("Saved locally in the edit dataset.");
                if let Some(error) = &draft.error {
                    ui.label(RichText::new(error).color(REMOVAL));
                }
                ui.add(
                    egui::TextEdit::multiline(&mut draft.note)
                        .hint_text("What should this suggestion do differently?")
                        .desired_width(280.0)
                        .desired_rows(3)
                        .char_limit(500),
                );
                ui.horizontal(|ui| {
                    submit = ui
                        .add_enabled(
                            !draft.note.trim().is_empty(),
                            egui::Button::new("Save feedback"),
                        )
                        .clicked();
                });
            });
        if submit {
            match self.feedback.note(
                draft.proposal_id,
                draft.edit.clone(),
                draft.note.trim().to_owned(),
            ) {
                Ok(()) => {
                    self.suggestion_feedback = None;
                    self.status = "Suggestion feedback recorded".into();
                }
                Err(error) => {
                    draft.error = Some(format!("Could not save feedback: {error}"));
                }
            }
        } else if !open || ctx.input_mut(|i| i.consume_key(Modifiers::NONE, Key::Escape)) {
            self.suggestion_feedback = None;
        }
    }

    fn suggestion_anchor(&self, mut s: Suggestion) -> Option<usize> {
        s.cut = self.display_cut(s.cut);
        let cuts = self.timeline_cuts(false);
        let anchor = self
            .transcript_sources
            .iter()
            .enumerate()
            .position(|(n, source)| {
                !transcript::is_removed(&self.transcript_words[n], &cuts)
                    && source.is_some_and(|i| {
                        gap_tag_after(&self.words, i, &s)
                            || transcript::is_cut(&self.words[i], &[s.cut])
                    })
            });
        anchor.or_else(|| {
            let time = self.source_to_timeline(s.cut.start);
            let visible = || {
                self.transcript_words
                    .iter()
                    .enumerate()
                    .filter(|(_, word)| !transcript::is_removed(word, &cuts))
            };
            visible()
                .find(|(_, word)| word.start >= time)
                .or_else(|| visible().next_back())
                .map(|(index, _)| index)
        })
    }

    fn suggestion_preview(
        &self,
        ui: &mut Ui,
        suggestion: Suggestion,
        anchor: usize,
        tail: usize,
        cuts: &[Cut],
    ) {
        let words = sentence_range(&self.transcript_words, anchor, tail.max(anchor))
            .filter(|&i| !transcript::is_removed(&self.transcript_words[i], cuts))
            .map(|i| {
                let source = self.transcript_sources[i].map(|i| &self.words[i]);
                let affected = source.is_some_and(|w| transcript::is_cut(w, &[suggestion.cut]));
                let removed = source.is_some_and(|w| transcript::is_removed(w, &[suggestion.cut]));
                (&self.transcript_words[i].text, affected, removed)
            })
            .collect::<Vec<_>>();
        let gap = !words.iter().any(|(_, affected, _)| *affected);
        let first_changed = words.iter().position(|(_, affected, _)| *affected);
        let last_changed = words.iter().rposition(|(_, affected, _)| *affected);
        ui.columns(2, |columns| {
            columns[0].horizontal_wrapped(|ui| {
                for (text, affected, _) in &words {
                    let label = RichText::new(text.as_str());
                    ui.label(if *affected {
                        label
                            .color(REMOVAL)
                            .background_color(REMOVAL_BG)
                            .strikethrough()
                    } else {
                        label
                    });
                }
                if gap {
                    ui.label(
                        RichText::new(format!("{:.1}s gap", suggestion.cut.duration()))
                            .color(REMOVAL)
                            .background_color(REMOVAL_BG)
                            .strikethrough(),
                    );
                }
            });
            Frame::new()
                .fill(REPLACEMENT_BG)
                .stroke(Stroke::new(1.0_f32, MINT))
                .corner_radius(4.0)
                .inner_margin(6.0)
                .show(&mut columns[1], |ui| {
                    ui.horizontal_wrapped(|ui| {
                        for (i, (text, affected, removed)) in words.iter().enumerate() {
                            if !removed {
                                let joined = first_changed == i.checked_add(1)
                                    || last_changed.is_some_and(|last| last + 1 == i);
                                let label = RichText::new(text.as_str());
                                ui.label(if *affected || joined {
                                    label.color(BG).background_color(MINT)
                                } else {
                                    label
                                });
                            }
                        }
                        if gap || words.iter().all(|(_, _, removed)| *removed) {
                            let label = if gap {
                                "Shorter gap"
                            } else {
                                "Sentence removed"
                            };
                            ui.label(RichText::new(label).color(BG).background_color(MINT));
                        }
                    });
                });
        });
    }

    fn suggestion_action(&mut self, action: SuggestionAction, ctx: &Context) {
        if matches!(action, SuggestionAction::Resume) {
            self.suggestion_snoozed_until = None;
            return;
        }
        let Some(index) = self.inline_suggestion() else {
            return;
        };
        match action {
            SuggestionAction::GoToOrAccept => {
                if let Some(anchor) = self.suggestion_anchor(self.review_suggestion(index))
                    && (self.suggestion_visible != Some(index)
                        || self
                            .cursor
                            .target(self.transcript_words.len())
                            .map(|word| word.index)
                            != Some(anchor)
                        || self.cursor.selection().is_some())
                {
                    self.cursor.place(anchor, false);
                    self.token_anchor = None;
                    self.token_selection = None;
                    self.transport.lock().unwrap().playing = false;
                    self.jump_suggestion = Some(index);
                    ctx.request_repaint();
                } else {
                    self.decide_suggestion(Decision::Accepted, ctx);
                }
            }
            SuggestionAction::Reject => self.decide_suggestion(Decision::Skipped, ctx),
            SuggestionAction::ToggleCollapsed => {
                self.suggestion_collapsed = !self.suggestion_collapsed
            }
            SuggestionAction::Snooze => {
                self.suggestion_snoozed_until =
                    Some(self.suggestion_time(ctx) + SUGGESTION_SNOOZE.as_secs_f64());
                ctx.request_repaint_after(SUGGESTION_SNOOZE);
            }
            SuggestionAction::Resume => {}
            SuggestionAction::Feedback => {
                if self.suggestion_feedback.is_none()
                    && let Some((proposal_id, edit)) = self.suggestion_feedback_edit(index)
                {
                    self.suggestion_feedback = Some(SuggestionFeedback {
                        proposal_id,
                        edit,
                        note: String::new(),
                        error: None,
                    });
                }
            }
        }
    }

    fn suggestion_badge(
        &mut self,
        ui: &mut Ui,
        rect: egui::Rect,
        index: usize,
    ) -> Option<SuggestionAction> {
        let snoozed = self.suggestion_snoozed_until.is_some();
        let badge = ui
            .interact(rect, ui.id().with("inline-suggestion"), Sense::click())
            .on_hover_text(if snoozed {
                "Resume suggestions"
            } else {
                "Inline Suggestion (Tab)"
            });
        ui.painter().rect_filled(
            rect,
            5.0,
            if snoozed {
                BORDER
            } else if badge.hovered() {
                ACTION_BLUE
            } else {
                Color32::from_rgb(39, 115, 156)
            },
        );
        let painter = ui.painter();
        let center = rect.center();
        let stroke = Stroke::new(1.2_f32, TEXT);
        if snoozed {
            for x in [-2.0, 2.0] {
                painter.line_segment([center + vec2(x, -4.0), center + vec2(x, 4.0)], stroke);
            }
            return badge.clicked().then_some(SuggestionAction::Resume);
        }
        let label = painter.layout_no_wrap("Tab".into(), egui::FontId::proportional(11.0), TEXT);
        let left = center.x - (label.size().x + 12.0) * 0.5;
        let icon = pos2(left + label.size().x + 3.0, center.y);
        let tip = icon + vec2(6.0, 0.0);
        painter.galley(pos2(left, center.y - label.size().y * 0.5), label, TEXT);
        painter.line_segment([icon, tip], stroke);
        for y in [-2.5, 2.5] {
            painter.line_segment([tip + vec2(-2.5, y), tip], stroke);
        }
        painter.line_segment([icon + vec2(9.0, -4.0), icon + vec2(9.0, 4.0)], stroke);
        let mut open = self.suggestion_menu == Some(index);
        if badge.clicked() {
            open = !open;
        }
        let action = egui::Popup::new(badge.id.with("menu"), ui.ctx().clone(), rect, ui.layer_id())
            .open_bool(&mut open)
            .close_behavior(egui::PopupCloseBehavior::CloseOnClickOutside)
            .frame(panel().fill(BG))
            .show(|ui| {
                ui.set_min_width(175.0);
                ui.label(RichText::new("Inline Suggestion").color(MUTED).strong());
                [
                    ("Go To / Accept    Tab", SuggestionAction::GoToOrAccept),
                    ("Reject    Escape", SuggestionAction::Reject),
                    (
                        if self.suggestion_collapsed {
                            "Show Expanded"
                        } else {
                            "Show Collapsed"
                        },
                        SuggestionAction::ToggleCollapsed,
                    ),
                    ("Snooze", SuggestionAction::Snooze),
                    ("Feedback", SuggestionAction::Feedback),
                ]
                .into_iter()
                .find_map(|(label, action)| ui.button(label).clicked().then_some(action))
            })
            .and_then(|response| response.inner);
        self.suggestion_menu = (open && action.is_none()).then_some(index);
        action
    }

    fn history(&mut self, redo: bool) {
        let mut redo_change = None;
        if redo {
            let Some(change) = self.session.redo() else {
                return;
            };
            redo_change = Some(change);
            self.feedback.redo();
            self.decision_model.redo();
        } else {
            if self.typing.take().is_some() {
                return;
            }
            if self.session.undo_change().is_none() {
                return;
            }
            self.feedback.undo();
            self.decision_model.undo();
        }
        self.token_selection = None;
        self.token_anchor = None;
        self.update_plan(None);
        #[cfg(not(target_arch = "wasm32"))]
        let cleared = self.clear_stale_agent_reviews(true);
        #[cfg(target_arch = "wasm32")]
        let cleared = false;
        self.suggestion_after = None;
        self.refresh_reviews();
        match (redo_change, self.session.focus) {
            (Some(Change::Decision(index, _)), _) => self.next_review(index),
            (Some(_), Some(index)) => self.next_review(index),
            _ => self.keep_review_focus(),
        }
        self.edits_changed();
        self.transport.lock().unwrap().playing = false;
        if let Some(i) = self.session.focus {
            self.seek(self.source_to_timeline(self.review_suggestion(i).cut.start));
        }
        self.queue();
        self.status = if cleared {
            "Previous-engine agent review cleared; reopen the agent to replan.".to_owned()
        } else if redo {
            "Redo • edit queue updated".to_owned()
        } else {
            "Undo • edit queue updated".to_owned()
        };
    }

    fn manual(&mut self, backward: bool, selection_only: bool, ctx: &Context) {
        if let Some((a, b)) = self.token_selection.take()
            && let Some(track) = &self.codec_track
        {
            let cut = Cut {
                start: track.time(a.min(b)),
                end: track.time(a.max(b) + 1),
            };
            self.status = format!(
                "Cut {} selected token frame(s) • decoding…",
                a.abs_diff(b) + 1
            );
            self.manual_cut(cut, Source::ManualToken, ctx);
            return;
        }
        if !self.cursor.active {
            return;
        }
        let cuts = self.timeline_cuts(false);
        let selection = self.cursor.selection().or_else(|| {
            (!selection_only)
                .then(|| {
                    self.cursor
                        .adjacent(&self.transcript_words, &cuts, backward)
                })
                .flatten()
                .map(|i| i..i + 1)
        });
        if let Some(range) = selection
            && self.transcript_words[range.clone()]
                .iter()
                .any(|word| !transcript::is_removed(word, &cuts))
        {
            self.stage_typing(range, false, String::new());
        }
    }

    fn copy_selection(&self, ctx: &Context) {
        let text = self.selection_text();
        if !text.is_empty() {
            ctx.copy_text(text);
        }
    }

    fn selection_text(&self) -> String {
        self.cursor.selection().map_or_else(String::new, |range| {
            transcript::selection_text(&self.transcript_words, range, &self.timeline_cuts(false))
        })
    }

    fn preview_clicked_word(&mut self, index: usize) {
        let target = transcript::CaretWord {
            index,
            after: false,
        };
        if !self.try_scrub_word(target, &self.timeline_cuts(false)) {
            self.seek(self.transcript_words[index].start);
        }
    }

    fn try_scrub_word(&mut self, target: transcript::CaretWord, cuts: &[Cut]) -> bool {
        if !self.can_preview() || !self.ensure_playback() {
            return false;
        }
        let word = &self.transcript_words[target.index];
        let time = if target.after { word.end } else { word.start };
        let pending = self.pending_span(word);
        let preview = (pending.is_none() && !transcript::is_removed(word, cuts)).then_some((
            target.index,
            Cut {
                start: word.start,
                end: word.end,
            },
        ));
        let mut t = self.transport.lock().unwrap();
        t.scrub_word(self.timeline_audio(), time, preview);
        #[cfg(target_arch = "wasm32")]
        {
            t.speech = pending;
        }
        true
    }

    fn move_caret(&mut self, key: Key, extend: bool, jump: bool) {
        self.token_selection = None;
        let cuts = self.timeline_cuts(false);
        let changed = self.cursor.navigate(
            key,
            extend,
            jump,
            &self.transcript_words,
            &cuts,
            &self.word_rects,
        );
        self.reveal_caret = true;
        if !changed {
            return;
        }
        if matches!(
            key,
            Key::ArrowLeft | Key::ArrowRight | Key::ArrowUp | Key::ArrowDown
        ) && let Some(target) = self.cursor.target(self.transcript_words.len())
            && self.try_scrub_word(target, &cuts)
        {
            return;
        }
        let mut t = self.transport.lock().unwrap();
        t.scrub = None;
        if matches!(key, Key::Home | Key::End)
            && !extend
            && t.playing
            && t.stop.is_none()
            && let Some(target) = self.cursor.target(self.transcript_words.len())
        {
            let word = &self.transcript_words[target.index];
            let time = if target.after { word.end } else { word.start };
            t.position = self.timeline_audio().at(time) as f64;
            t.last_played = None;
        }
    }

    fn manual_cut(&mut self, cut: Cut, source: Source, ctx: &Context) {
        let previous = self.session.focus;
        let edit = self.feedback_edit(cut, source, None, None);
        self.session.add_manual(cut);
        self.edits_changed();
        self.record_feedback(Action::Manual, None, edit);
        self.update_plan(Some(cut));
        self.refresh_after_manual();
        if self.session.focus != previous {
            self.delay_suggestion(ctx);
            self.watch_caret_suggestion(ctx);
        }
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn export(&mut self) {
        let path = std::env::var_os("TAB_AUDIO_EXPORT").unwrap_or_else(|| {
            match self.codec {
                Codec::Crossfade => "tab-audio-edited.wav",
                Codec::Mimi => "tab-audio-mimi.wav",
                Codec::SpeechTokenizer => "tab-audio-speechtokenizer.wav",
            }
            .into()
        });
        self.export_to(std::path::Path::new(&path));
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn export_to(&mut self, path: &std::path::Path) {
        let decoded = self.transport.lock().unwrap().decoded.clone();
        if self.timeline.is_none() && self.codec != Codec::Crossfade && decoded.is_none() {
            return;
        }
        let result =
            File::create_new(path)
                .map_err(hound::Error::from)
                .and_then(|f| match decoded {
                    Some(take) => Plan(vec![]).write(&take.audio, f),
                    None => self.write_timeline(f),
                });
        let exported = result.is_ok();
        self.status = match result {
            Ok(()) => format!("Exported {}", path.display()),
            Err(e) => format!("Export failed: {e}"),
        };
        if exported {
            self.warn_pending_export();
        }
    }

    #[cfg(target_arch = "wasm32")]
    fn export(&mut self) {
        let mut wav = std::io::Cursor::new(Vec::new());
        let result = self
            .write_timeline(&mut wav)
            .map_err(|error| error.to_string())
            .and_then(|()| crate::web::download_wav(wav.get_ref()));
        let exported = result.is_ok();
        self.status = match result {
            Ok(()) => "Downloaded tab-audio-edited.wav".into(),
            Err(error) => format!("Export failed: {error}"),
        };
        if exported {
            self.warn_pending_export();
        }
    }

    #[cfg(target_arch = "wasm32")]
    fn export_dataset(&mut self) {
        self.status = match feedback::export() {
            Ok(()) => "Downloaded tab-audio-feedback.jsonl".into(),
            Err(error) => format!("Dataset export failed: {error}"),
        };
    }

    #[cfg(all(not(target_arch = "wasm32"), feature = "fish"))]
    fn fish_infill(&mut self, ctx: &Context, cut: Cut) {
        let (send, receive) = mpsc::channel();
        self.fish = Some(receive);
        let audio = self.audio.clone();
        let words = self.words.clone();
        let ctx = ctx.clone();
        self.status = "Fish Audio is rendering this suggestion as a separate take…".to_owned();
        std::thread::spawn(move || {
            let result = crate::ml::infill(&audio, &words, &Plan(vec![]), cut)
                .and_then(|wav| Ok(File::create_new("tab-audio-infill.wav")?.write_all(&wav)?));
            let _ = send.send(result.map_err(|e| e.to_string()));
            ctx.request_repaint();
        });
    }

    fn shortcuts(&mut self, ctx: &Context) {
        if let Some(id) = self.rewrite_modify_button.take()
            && let Some(scope) = self.rewrite_scope.clone()
            && ctx.read_response(id).is_some_and(|button| button.clicked())
        {
            self.open_modify(scope, ctx);
        }
        if self.suggestion_feedback.is_some() {
            return;
        }
        if self.typing.is_some() {
            let (decision, save) = ctx.input_mut(|input| {
                let mut decision = None;
                let mut save = false;
                input.events.retain(|event| {
                    match Shortcut::from_event(event) {
                        Some((Shortcut::Accept, false)) => decision = Some(Decision::Accepted),
                        Some((Shortcut::Skip, false)) => decision = Some(Decision::Skipped),
                        Some((Shortcut::Accept | Shortcut::Skip, true)) => {}
                        Some((Shortcut::Save, repeat)) => save |= !repeat,
                        _ => return true,
                    }
                    false
                });
                (decision, save)
            });
            if let Some(decision) = decision {
                if let Some(typing) = &mut self.typing
                    && let Some(suffix) = typing.completion.take()
                {
                    if decision == Decision::Skipped {
                        return;
                    }
                    typing.text.push_str(&suffix);
                }
                self.decide(decision, ctx);
                self.watch_caret_suggestion(ctx);
            }
            if save {
                self.request_save(ctx);
            }
            return;
        }
        if self.prompt.is_some() {
            let (close, save) = ctx.input_mut(|input| {
                let mut close = false;
                let mut save = false;
                input
                    .events
                    .retain(|event| match Shortcut::from_event(event) {
                        Some((Shortcut::Agent | Shortcut::Skip, repeat)) => {
                            close |= !repeat;
                            false
                        }
                        Some((Shortcut::Accept | Shortcut::Previous | Shortcut::Rewrite, _)) => {
                            false
                        }
                        Some((Shortcut::Save, repeat)) => {
                            save |= !repeat;
                            false
                        }
                        _ => true,
                    });
                (close, save)
            });
            if save {
                self.request_save(ctx);
            }
            if close {
                self.prompt = None;
                self.modify_scope = None;
                self.prompt_error = None;
            }
            return;
        }
        ctx.memory_mut(|m| m.move_focus(egui::FocusDirection::None));
        let text = ctx.input_mut(|input| {
            let mut text = String::new();
            input.events.retain(|event| {
                if let egui::Event::Text(value) | egui::Event::Paste(value) = event
                    && (!text.is_empty() || !value.trim().is_empty())
                {
                    text.push_str(value);
                    false
                } else {
                    true
                }
            });
            text
        });
        if !text.is_empty() {
            self.begin_typing(text);
            if let Some(typing) = &mut self.typing {
                typing.complete_after =
                    Some(ctx.input(|i| i.time) + COMPLETION_DELAY.as_secs_f64());
            }
            return;
        }
        for action in ctx.input_mut(|i| Shortcut::consume(&mut i.events)) {
            match action {
                Shortcut::Accept => {
                    self.suggestion_menu = None;
                    self.suggestion_action(SuggestionAction::GoToOrAccept, ctx);
                }
                Shortcut::Previous => {
                    self.previous_suggestion();
                }
                Shortcut::Skip => {
                    self.suggestion_menu = None;
                    if self.rewrite_scope.take().is_none() {
                        self.suggestion_action(SuggestionAction::Reject, ctx);
                    }
                }
                Shortcut::Undo | Shortcut::Redo => {
                    self.history(matches!(action, Shortcut::Redo));
                    self.watch_caret_suggestion(ctx);
                }
                Shortcut::Play => self.toggle(),
                Shortcut::Delete => self.manual(false, false, ctx),
                Shortcut::Backspace => self.manual(true, false, ctx),
                Shortcut::SelectAll => {
                    self.select_all();
                    self.watch_caret_suggestion(ctx);
                }
                Shortcut::Copy => self.copy_selection(ctx),
                Shortcut::Cut => {
                    self.copy_selection(ctx);
                    if self.cursor.selection().is_some() {
                        self.manual(false, true, ctx);
                    }
                }
                Shortcut::Save => self.request_save(ctx),
                Shortcut::Move(key, extend, jump) => {
                    self.move_caret(key, extend, jump);
                    self.watch_caret_suggestion(ctx);
                }
                Shortcut::Agent => {
                    if !self.agent_busy() {
                        self.prompt = Some(String::new());
                        self.focus_prompt = true;
                        break;
                    }
                }
                Shortcut::Rewrite => {
                    self.open_rewrite = self.cursor.selection().is_some() && !self.agent_busy();
                }
            }
        }
    }

    fn previous_suggestion(&mut self) {
        if self.inline_suggestion().is_none() {
            return;
        }
        if self.decision_model.has_feedback() {
            if let Some(position) = self
                .pending_reviews
                .iter()
                .position(|i| Some(*i) == self.session.focus)
            {
                self.session.focus = position
                    .checked_sub(1)
                    .map(|previous| self.pending_reviews[previous])
                    .or_else(|| self.pending_reviews.last().copied());
            }
        } else {
            let cuts = self.playback_cuts();
            self.session.focus = self
                .session
                .previous_matching(|i| self.valid_suggestion(i, &cuts));
        }
        self.token_anchor = None;
        self.token_selection = None;
        self.queue();
    }

    fn select_all(&mut self) {
        self.token_selection = None;
        self.transport.lock().unwrap().scrub = None;
        self.cursor.select_all(self.transcript_words.len());
    }

    fn agent_busy(&self) -> bool {
        #[cfg(target_arch = "wasm32")]
        return false;
        #[cfg(not(target_arch = "wasm32"))]
        self.agent_job.is_some()
    }

    fn submit_agent(&mut self, ctx: &Context) {
        let selection = self
            .modify_scope
            .clone()
            .or_else(|| self.cursor.selection());
        let Some((scope, selected)) = self.agent_scope(selection) else {
            self.prompt_error = Some("Select at least one original transcript word for the agent.");
            return;
        };
        if let Some(goal) = self.prompt.take() {
            self.modify_scope = None;
            self.prompt_error = None;
            let request = self.agent_request(goal, scope, selected);
            self.run_agent(ctx, request, false);
        }
    }

    fn agent_scope(&self, selection: Option<Range<usize>>) -> Option<(Range<usize>, bool)> {
        if let Some(range) = selection {
            let mut sources = self.transcript_sources.get(range)?.iter().flatten();
            let &first = sources.next()?;
            Some((
                first..sources.next_back().copied().unwrap_or(first) + 1,
                true,
            ))
        } else {
            Some((0..self.words.len(), false))
        }
    }

    fn run_agent(
        &mut self,
        #[cfg_attr(target_arch = "wasm32", allow(unused_variables))] ctx: &Context,
        request: agent::Request,
        local_only: bool,
    ) {
        #[cfg(target_arch = "wasm32")]
        self.apply_review(agent::run(request, local_only).map_err(|error| error.to_string()));
        #[cfg(not(target_arch = "wasm32"))]
        {
            let (send, receive) = mpsc::channel();
            self.agent_job = Some((self.edit_revision, receive));
            let ctx = ctx.clone();
            self.status = "Agent is planning and checking joins…".into();
            std::thread::spawn(move || {
                let _ =
                    send.send(agent::run(request, local_only).map_err(|error| error.to_string()));
                ctx.request_repaint();
            });
        }
    }

    fn agent_request(
        &self,
        goal: String,
        scope: std::ops::Range<usize>,
        selection: bool,
    ) -> agent::Request {
        agent::Request {
            goal,
            audio: self.audio.clone(),
            words: self.words.clone(),
            scope,
            selection,
            editor_words: None,
            suggestions: self.suggestions.clone(),
            applied: self.cuts(),
            codec: self.effective_codec(),
            track: self.effective_track().cloned(),
            #[cfg(all(not(target_arch = "wasm32"), feature = "whisper"))]
            whisper_model: self.whisper_model.clone(),
        }
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn poll_agent(&mut self) {
        let Some((revision, receiver)) = &self.agent_job else {
            return;
        };
        let result = match receiver.try_recv() {
            Ok(result) => result,
            Err(mpsc::TryRecvError::Empty) => return,
            Err(mpsc::TryRecvError::Disconnected) => Err("Worker stopped unexpectedly.".into()),
        };
        let stale = *revision != self.edit_revision;
        self.agent_job = None;
        if stale {
            self.status = "Edit or engine changed; open the agent again to replan.".into();
            return;
        }
        self.apply_review(result);
    }

    fn apply_review(&mut self, result: Result<agent::Review, String>) -> Vec<usize> {
        let review = match result {
            Ok(review) => review,
            Err(error) => {
                self.status = format!("Agent: {error}");
                return Vec::new();
            }
        };
        let count = review.edits.len();
        let warnings = review.edits.iter().filter(|e| e.warning.is_some()).count();
        let mut added = Vec::new();
        let track = if review.codec == Codec::Crossfade {
            None
        } else {
            review.track.as_deref()
        };
        for edit in review.edits {
            let target = Self::cut_for_track(track, edit.cut);
            let mut takes = None;
            let mut matching_retake = None;
            let mut matching_cut = None;
            for (i, suggestion) in self.suggestions.iter().enumerate() {
                let pending = self.session.decisions[i] == Decision::Pending;
                let cut = Self::cut_for_track(track, suggestion.cut);
                if pending && cut == target {
                    matching_cut.get_or_insert(i);
                }
                if let Some([first, second]) = suggestion.takes {
                    let between = first.end..=second.start;
                    let matches_attempt = (edit.cut.start == first.start
                        && between.contains(&edit.cut.end))
                        || (edit.cut.end == second.end && between.contains(&edit.cut.start));
                    if matches_attempt {
                        takes.get_or_insert([first, second]);
                        if pending && suggestion.cut.overlaps(edit.cut) {
                            matching_retake.get_or_insert(i);
                        }
                    }
                }
            }
            let index = matching_retake.or(matching_cut).unwrap_or_else(|| {
                let i = self.suggestions.len();
                self.suggestions.push(Suggestion {
                    takes,
                    kind: Kind::Agent,
                    cut: edit.cut,
                });
                self.session.decisions.push(Decision::Pending);
                i
            });
            let retake = matching_retake == Some(index);
            let effective_cut = if retake {
                edit.cut
            } else {
                self.suggestions[index].cut
            };
            if self.review_suggestion(index).cut != effective_cut
                && self.session.can_redo_decision(index)
            {
                self.session.clear_redo();
                self.feedback.clear_redo();
                self.decision_model.clear_redo();
            }
            let proposal = self.feedback_edit(
                edit.cut,
                Source::Agent,
                Some(Kind::Agent),
                Some((review.source, edit.warning.is_some())),
            );
            let proposal_id = self.feedback.suggest(proposal);
            self.agent_edits.insert(
                index,
                ReviewedEdit {
                    #[cfg(not(target_arch = "wasm32"))]
                    codec: review.codec,
                    retake,
                    edit,
                    planner: review.source,
                    proposal_id,
                },
            );
            added.push(index);
        }
        self.refresh_reviews();
        let first = if self.decision_model.has_feedback() {
            self.pending_reviews
                .iter()
                .copied()
                .find(|i| added.contains(i))
        } else {
            added.first().copied()
        };
        if let Some(first) = first {
            self.session.focus = Some(first);
            #[cfg(not(target_arch = "wasm32"))]
            {
                self.suggestion_ready = true;
                self.suggestion_idle_until = None;
                self.suggestion_after = None;
                self.suggestion_menu = None;
            }
            if self.cursor.active {
                self.cursor.place(self.cursor.caret, false);
            }
            self.token_selection = None;
            self.token_anchor = None;
            self.seek(self.source_to_timeline(self.review_suggestion(first).cut.start));
            self.queue();
        }
        self.status = format!(
            "{} • {count} agent edit(s) to review, {warnings} seam warning(s){}",
            review.source,
            review
                .note
                .map_or_else(String::new, |note| format!(" • {note}"))
        );
        added
    }

    fn agent_prompt(&mut self, ui: &mut Ui) {
        if self.agent_busy() {
            ui.label(caption("AGENT / PLANNING AND CHECKING JOINS…", VIOLET));
            ui.add_space(12.0);
        } else if self.modify_scope.is_none()
            && let Some(goal) = &mut self.prompt
        {
            ui.label(caption(
                if self.cursor.selection().is_some() {
                    "AGENT / SELECTED WORDS"
                } else {
                    "AGENT / WHOLE CLIP"
                },
                VIOLET,
            ));
            let submit = ui
                .horizontal(|ui| {
                    let field = ui.add(
                        egui::TextEdit::singleline(goal)
                            .hint_text("What should change? e.g. remove fillers")
                            .desired_width((ui.available_width() - 105.0).max(100.0))
                            .char_limit(1000),
                    );
                    if std::mem::take(&mut self.focus_prompt) {
                        field.request_focus();
                    }
                    let enter =
                        field.lost_focus() && ui.input(|input| input.key_pressed(Key::Enter));
                    (ui.add_enabled(!goal.trim().is_empty(), egui::Button::new("Plan edits"))
                        .clicked()
                        || enter)
                        && !goal.trim().is_empty()
                })
                .inner;
            ui.label(RichText::new(if agent::is_online() {
                "Sends the goal and scoped transcript to the configured planner API, not the audio."
            } else {
                "Offline planner · edit suggestions only · Esc closes the prompt"
            }).small().color(MUTED));
            ui.add_space(12.0);
            if submit {
                self.submit_agent(ui.ctx());
            }
            if let Some(error) = self.prompt_error {
                ui.label(RichText::new(error).small().color(Color32::LIGHT_YELLOW));
            }
        }
    }

    fn modify_prompt(
        ui: &mut Ui,
        goal: &mut String,
        focus_prompt: &mut bool,
        error: Option<&str>,
    ) -> (bool, bool) {
        let line = |ui: &mut Ui| {
            let (rect, _) = ui.allocate_exact_size(vec2(ui.available_width(), 1.0), Sense::hover());
            ui.painter().rect_filled(rect, 0.0, ACTION_BLUE);
        };
        ui.vertical(|ui| {
            ui.set_width(ui.available_width());
            line(ui);
            let (send, close) = ui.horizontal(|ui| {
                let id = ui.make_persistent_id("modify-instruction");
                let focus = std::mem::take(focus_prompt);
                if focus {
                    egui::text_edit::TextEditState::default().store(ui.ctx(), id);
                    ui.memory_mut(|memory| memory.request_focus(id));
                }
                let field = ui.add(
                    egui::TextEdit::singleline(goal)
                        .id(id)
                        .hint_text("Modify selected code")
                        .desired_width((ui.available_width() - 70.0).max(50.0))
                        .char_limit(1000),
                );
                if focus {
                    field.request_focus();
                    ui.scroll_to_rect(field.rect, None);
                    if ui.ctx().output(|output| output.ime.is_none()) {
                        *focus_prompt = true;
                        ui.ctx().request_discard("Focus the visible Modify field");
                    }
                }
                let enter = field.lost_focus() && ui.input(|i| i.key_pressed(Key::Enter));
                let send = ui
                    .add_enabled(!goal.trim().is_empty(), egui::Button::new("").min_size(vec2(20.0, 18.0)))
                    .on_hover_text("Send instruction");
                send.widget_info(|| egui::WidgetInfo::labeled(egui::WidgetType::Button, send.enabled(), "Send instruction"));
                ui.painter().arrow(
                    send.rect.center() + vec2(0.0, 4.0),
                    vec2(0.0, -8.0),
                    ui.style().interact(&send).fg_stroke,
                );
                let close = ui.button("×").on_hover_text("Close Modify").clicked();
                ((send.clicked() || enter) && !goal.trim().is_empty(), close)
            }).inner;
            ui.horizontal(|ui| {
                ui.label(caption("+  ◈  Auto  |  Balance", MUTED));
                if agent::is_online() {
                    ui.label(RichText::new("Sends the instruction and selected transcript to the configured planner.").small().color(MUTED));
                }
            });
            if let Some(error) = error {
                ui.label(RichText::new(error).color(REMOVAL));
            }
            line(ui);
            (send, close)
        }).inner
    }

    fn rewrite_menu(&mut self, ui: &mut Ui, anchor: egui::Pos2, scope: Range<usize>) {
        let rect = egui::Rect::from_center_size(anchor, vec2(22.0, 22.0));
        let button = ui.interact(rect, ui.id().with(("rewrite", scope.start)), Sense::click());
        let shortcut = if ui.ctx().os() == egui::os::OperatingSystem::Mac {
            "⌘."
        } else {
            "Ctrl+."
        };
        let button = button
            .on_hover_text(format!("Show Code Actions ({shortcut})"))
            .on_hover_cursor(egui::CursorIcon::PointingHand);
        if button.hovered() {
            ui.painter().rect_filled(rect, 4.0, BORDER);
        }
        for (offset, radius) in [((-2.0, -2.0), 6.0), ((5.0, 4.0), 3.5)] {
            let center = anchor + vec2(offset.0, offset.1);
            let arm = radius * 0.32;
            let points = [
                (0.0, -radius),
                (arm, -arm),
                (radius, 0.0),
                (arm, arm),
                (0.0, radius),
                (-arm, arm),
                (-radius, 0.0),
                (-arm, -arm),
            ];
            ui.painter().add(egui::Shape::convex_polygon(
                points
                    .into_iter()
                    .map(|(x, y)| center + vec2(x, y))
                    .collect(),
                Color32::from_rgb(255, 205, 63),
                Stroke::NONE,
            ));
        }
        let keyboard_open = std::mem::take(&mut self.open_rewrite);
        let mut open = self.rewrite_scope.as_ref() == Some(&scope);
        if keyboard_open {
            open = true;
        } else if button.clicked() {
            open = !open;
        }
        let action = egui::Popup::new(
            button.id.with("actions"),
            ui.ctx().clone(),
            rect,
            ui.layer_id(),
        )
        .open_bool(&mut open)
        .close_behavior(egui::PopupCloseBehavior::CloseOnClickOutside)
        .frame(panel().fill(BG))
        .width(150.0)
        .show(|ui| {
            ui.set_min_width(150.0);
            ui.label(RichText::new("Rewrite").color(MUTED).strong());
            ui.add_space(5.0);
            let modify = ui.add_sized([150.0, 25.0], egui::Button::new("Modify"));
            self.rewrite_modify_button = Some(modify.id);
            if modify.clicked() {
                ui.close();
                Some(true)
            } else if ui
                .add_sized([150.0, 25.0], egui::Button::new("Review"))
                .clicked()
            {
                ui.close();
                Some(false)
            } else {
                None
            }
        })
        .and_then(|result| result.inner);
        self.rewrite_scope = open.then(|| scope.clone());
        match action {
            Some(true) => {
                self.open_modify(scope, ui.ctx());
                ui.ctx()
                    .request_discard("Lay out and focus the Modify prompt");
            }
            Some(false) => {
                if let Some((scope, selected)) = self.agent_scope(Some(scope)) {
                    let mut request = self.agent_request(
                        "remove fillers, pauses, retakes, and breaths".into(),
                        scope,
                        selected,
                    );
                    request.suggestions = self
                        .session
                        .pending_from(0)
                        .map(|i| self.suggestions[i])
                        .collect();
                    self.run_agent(ui.ctx(), request, true);
                } else {
                    self.status =
                        "Select at least one original transcript word for the agent.".into();
                }
            }
            None => {}
        }
    }

    fn open_modify(&mut self, scope: Range<usize>, ctx: &Context) {
        let mut goal = String::new();
        let mut remaining = 1000;
        ctx.input_mut(|input| {
            input.events.retain(|event| {
                if let egui::Event::Text(text) | egui::Event::Paste(text) = event {
                    for ch in text.chars().filter(|ch| !ch.is_control()).take(remaining) {
                        goal.push(ch);
                        remaining -= 1;
                    }
                    false
                } else {
                    true
                }
            });
        });
        self.rewrite_scope = None;
        self.modify_scope = Some(scope);
        self.prompt = Some(goal);
        self.prompt_error = None;
        self.focus_prompt = true;
    }

    fn display_cut(&self, cut: Cut) -> Cut {
        Self::cut_for_track(self.effective_track().map(Arc::as_ref), cut)
    }

    fn cut_for_track(track: Option<&TokenTrack>, cut: Cut) -> Cut {
        track.map_or(cut, |track| {
            let range = track.range(cut);
            Cut {
                start: track.time(range.start),
                end: track.time(range.end),
            }
        })
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn codec_strip(&mut self, ui: &mut Ui, position: f64) {
        let mut selected = self.codec;
        ui.horizontal(|ui| {
            ui.label(caption("PREVIEW ENGINE", MUTED));
            egui::ComboBox::from_id_salt("codec")
                .selected_text(self.codec.to_string())
                .show_ui(ui, |ui| {
                    for engine in [Codec::Crossfade, Codec::Mimi, Codec::SpeechTokenizer] {
                        ui.add_enabled_ui(engine.available(), |ui| {
                            ui.selectable_value(&mut selected, engine, engine.to_string())
                                .on_disabled_hover_text(
                                    "Configure the local model; see the README.",
                                );
                        });
                    }
                });
            if let Some(track) = &self.codec_track {
                ui.label(caption(
                    format!(
                        "{} FRAMES/S  •  {} CODEBOOKS  •  {:.2} KBPS",
                        track.spec.fps(),
                        track.spec.codebooks,
                        track.spec.bitrate() / 1000.0,
                    ),
                    VIOLET,
                ));
            } else {
                ui.label(caption(
                    if self.codec == Codec::Crossfade {
                        "PCM BASELINE  /  NO TOKENS"
                    } else if self.codec_busy {
                        "ENCODING FRAMES…"
                    } else {
                        "NO TOKEN TRACK"
                    },
                    MUTED,
                ));
            }
        });
        if selected != self.codec {
            self.choose_codec(selected);
        }
        let Some(track) = &self.codec_track else {
            return;
        };
        if track.frames.is_empty() {
            return;
        }
        let cuts: Vec<_> = self.cuts().into_iter().map(|c| track.range(c)).collect();
        let focus = self
            .inline_suggestion()
            .map(|i| track.range(self.review_suggestion(i).cut));
        let center = self.token_anchor.unwrap_or_else(|| {
            focus
                .as_ref()
                .map_or(position * track.spec.fps(), |r| r.start as f64)
                / track.spec.fps()
        });
        let len = track.frames.len();
        let visible = ((track.spec.fps() * 3.1).round() as usize).min(len);
        let start = ((center * track.spec.fps()) as usize)
            .saturating_sub(visible / 3)
            .min(len - visible);
        let end = start + visible;
        ui.add_space(7.0);
        ui.horizontal(|ui| {
            ui.label(caption(
                format!(
                    "TOKEN STRIP  /  {:04}–{:04}  /  {} TOTAL",
                    start,
                    end - 1,
                    len
                ),
                TEXT,
            ));
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                ui.label(caption(
                    "VIOLET: NEXT   MINT: CUT   CLICK / SHIFT+CLICK: SELECT",
                    MUTED,
                ));
            });
        });
        ui.add_space(5.0);
        let (rect, response) =
            ui.allocate_exact_size(vec2(ui.available_width(), 61.0), Sense::click());
        let painter = ui.painter_at(rect);
        painter.rect_filled(rect, 4.0, BG);
        let width = rect.width() / visible as f32;
        let row = rect.height() / track.spec.codebooks as f32;
        let hovered = response
            .hover_pos()
            .map(|p| (start + ((p.x - rect.left()) / width) as usize).min(end - 1));
        for (i, frame) in track.frames.iter().enumerate().take(end).skip(start) {
            let picked = self
                .token_selection
                .is_some_and(|(a, b)| (a.min(b)..=a.max(b)).contains(&i));
            let removed = cuts.iter().any(|r| r.contains(&i));
            let pending = focus.as_ref().is_some_and(|r| r.contains(&i));
            let x = rect.left() + (i - start) as f32 * width;
            for (book, &id) in frame.iter().enumerate() {
                let tone = (id % 41) as u8;
                let color = if picked {
                    Color32::from_rgb(215, 157 + tone, 110)
                } else if removed {
                    Color32::from_rgb(59 + tone, 148 + tone, 123 + tone)
                } else if pending {
                    Color32::from_rgb(110 + tone, 82 + tone, 168 + tone)
                } else {
                    Color32::from_rgb(52 + tone, 47 + tone, 80 + tone)
                };
                painter.rect_filled(
                    egui::Rect::from_min_size(
                        pos2(x + 0.65, rect.top() + book as f32 * row + 0.55),
                        vec2((width - 1.3).max(0.6), row - 1.1),
                    ),
                    0.0,
                    color,
                );
            }
            if hovered == Some(i) {
                painter.line_segment(
                    [pos2(x, rect.top()), pos2(x, rect.bottom())],
                    Stroke::new(1.0_f32, TEXT),
                );
            }
        }
        if let Some(i) = hovered {
            let word = self.words.iter().find(|word| {
                track
                    .range(Cut {
                        start: word.start,
                        end: word.end,
                    })
                    .contains(&i)
            });
            let text = word.map_or_else(
                || "no aligned word".to_owned(),
                |w| {
                    format!(
                        "“{}” · {} frame(s)",
                        w.text,
                        track
                            .range(Cut {
                                start: w.start,
                                end: w.end
                            })
                            .len()
                    )
                },
            );
            response.clone().on_hover_text(format!(
                "Frame {i} · {}–{} · {text}\nRVQ IDs: {:?}",
                clock(track.time(i)),
                clock(track.time(i + 1)),
                track.frames[i]
            ));
            if response.clicked() {
                let shift = ui.input(|i| i.modifiers.shift);
                self.token_selection = Some((
                    if shift {
                        self.token_selection.map_or(i, |(first, _)| first)
                    } else {
                        i
                    },
                    i,
                ));
                self.cursor = Cursor::default();
                self.seek(self.source_to_timeline(track.time(i)));
            }
        }
        ui.add_space(5.0);
        let aligned = self
            .words
            .iter()
            .filter(|w| w.start < track.time(end) && w.end > track.time(start))
            .take(7)
            .map(|w| {
                format!(
                    "{} · {}",
                    w.text,
                    track
                        .range(Cut {
                            start: w.start,
                            end: w.end
                        })
                        .len()
                )
            })
            .collect::<Vec<_>>()
            .join("    ");
        let summary = self.token_selection.map_or_else(
            || format!("FRAMES PER WORD   {aligned}"),
            |(a, b)| {
                format!(
                    "SELECTED {} FRAME(S)  /  DELETE TO SPLICE",
                    a.abs_diff(b) + 1
                )
            },
        );
        ui.label(caption(summary, MUTED));
    }

    fn waveform(&mut self, ui: &mut Ui, position: f64) {
        let (rect, response) =
            ui.allocate_exact_size(vec2(ui.available_width(), 69.0), Sense::click_and_drag());
        let response = response.on_hover_cursor(egui::CursorIcon::ResizeHorizontal);
        let duration = self.timeline_audio().duration();
        let primary = egui::PointerButton::Primary;
        let position = if rect.width() > 0.0
            && (response.clicked_by(primary)
                || (response.dragged_by(primary) && response.drag_delta().x != 0.0)
                || response.drag_stopped_by(primary))
            && let Some(at) = response.interact_pointer_pos()
        {
            let time = f64::from(((at.x - rect.left()) / rect.width()).clamp(0.0, 1.0)) * duration;
            self.seek_playhead(time);
            time
        } else {
            position
        };
        let painter = ui.painter_at(rect);
        painter.rect_filled(rect, 7.0, BG);
        let dx = rect.width() / self.peaks.len() as f32;
        let duration = duration.max(0.001);
        let mid = rect.center().y;
        let cuts = self.timeline_cuts(false);
        let focus = self.inline_suggestion().map(|i| {
            let cut = self.display_cut(self.review_suggestion(i).cut);
            Cut {
                start: self.source_to_timeline(cut.start),
                end: self.source_to_timeline(cut.end),
            }
        });
        for (i, peak) in self.peaks.iter().enumerate() {
            let t = i as f64 / self.peaks.len() as f64 * duration;
            let x = rect.left() + (i as f32 + 0.5) * dx;
            let h = 1.0 + peak.sqrt() * 27.0;
            let within = |c: Cut| t >= c.start && t < c.end;
            let color = if cuts.iter().copied().any(within) {
                MINT
            } else if focus.is_some_and(within) {
                VIOLET
            } else {
                Color32::from_rgb(118, 102, 150)
            };
            painter.line_segment(
                [pos2(x, mid - h), pos2(x, mid + h)],
                Stroke::new(dx.min(2.3) * 0.72, color),
            );
        }
        let cursor = rect.left() + rect.width() * (position / duration).clamp(0.0, 1.0) as f32;
        painter.line_segment(
            [pos2(cursor, rect.top()), pos2(cursor, rect.bottom())],
            Stroke::new(1.5_f32, TEXT),
        );
    }

    fn transcript(
        &mut self,
        ui: &mut Ui,
        audition_position: Option<f64>,
        playing_word: Option<usize>,
        height: f32,
    ) -> Option<usize> {
        let active_index = self.inline_suggestion();
        let badge_index = active_index.or_else(|| {
            self.suggestion_snoozed_until
                .and(self.session.focus)
                .filter(|_| self.typing.is_none())
        });
        let anchor = badge_index.and_then(|i| self.suggestion_anchor(self.review_suggestion(i)));
        let jump = active_index.is_some() && self.jump_suggestion.take() == active_index;
        let mut action = None;
        self.suggestion_visible = None;
        let mut typing = self.typing.take();
        let cuts = self.timeline_cuts(false);
        let mut last = None;
        let mut click = None;
        let mut drag_start = None;
        let mut hover = None;
        let moved = ui.input(|input| {
            input.events.iter().any(|event| {
                matches!(
                    event,
                    egui::Event::PointerMoved(_) | egui::Event::PointerGone
                )
            })
        });
        let pointer = ui.input(|input| input.pointer.hover_pos());
        let mut over_controls = false;
        let active = active_index.map(|i| {
            let mut s = self.review_suggestion(i);
            s.cut = self.display_cut(s.cut);
            s
        });
        let active = active.filter(|_| !self.suggestion_collapsed);
        let tail = active
            .and_then(|s| {
                self.transcript_sources
                    .iter()
                    .enumerate()
                    .rev()
                    .find_map(|(n, source)| {
                        (!transcript::is_removed(&self.transcript_words[n], &cuts)
                            && source.is_some_and(|i| transcript::is_cut(&self.words[i], &[s.cut])))
                        .then_some(n)
                    })
            })
            .or(anchor);
        let mut suggestion_marker = None;
        let mut word_rects = Vec::with_capacity(self.transcript_words.len());
        let selection = self
            .modify_scope
            .clone()
            .or_else(|| self.cursor.selection());
        let modify_at = self.modify_scope.as_ref().and_then(|range| {
            range.clone().find(|&i| {
                self.transcript_words
                    .get(i)
                    .is_some_and(|word| !transcript::is_removed(word, &cuts))
            })
        });
        let mut modify_action = (false, false);
        let mut modify_prompt = if modify_at.is_some() {
            self.prompt.take()
        } else {
            None
        };
        let mut focus_prompt = self.focus_prompt;
        let caret_word = self.cursor.target(self.transcript_words.len());
        let reveal_caret = std::mem::take(&mut self.reveal_caret);
        egui::ScrollArea::vertical()
            .id_salt("transcript")
            .max_height(height)
            .auto_shrink([false; 2])
            .scroll_source(egui::scroll_area::ScrollSource {
                drag: false,
                ..Default::default()
            })
            .show(ui, |ui| {
                let gutter = ui.cursor().left();
                ui.horizontal_top(|ui| {
                    ui.add_space(62.0);
                    ui.vertical(|ui| {
                        if self.transcript_words.is_empty()
                            && let Some(typing) = &mut typing
                        {
                            ui.horizontal(|ui| typing_field(ui, typing, &self.words));
                        }
                        for (i, w) in self.transcript_words.iter().enumerate() {
                            if last == Some(w.paragraph) {
                                continue;
                            }
                            last = Some(w.paragraph);
                            let group = self.transcript_words[i..]
                                .iter()
                                .take_while(|w| w.paragraph == last.unwrap());
                            let paragraph = i..i + group.clone().count();
                            if group.clone().all(|w| transcript::is_removed(w, &cuts))
                                && !anchor.is_some_and(|i| paragraph.contains(&i))
                                && !typing.as_ref().is_some_and(|typing| {
                                    paragraph.contains(&typing.visible.start)
                                        || typing.visible.start == paragraph.end && typing.trailing
                                })
                            {
                                continue;
                            }
                            ui.horizontal_wrapped(|ui| {
                                ui.spacing_mut().item_spacing = vec2(5.0, 10.0);
                                for (i, w) in (i..).zip(group) {
                                    if let Some(typing) = &mut typing
                                        && typing.visible.start == i
                                        && (!typing.trailing
                                            || !typing.visible.is_empty()
                                            || i == 0)
                                    {
                                        typing_field(ui, typing, &self.words);
                                    }
                                    if modify_at == Some(i)
                                        && let Some(goal) = &mut modify_prompt
                                    {
                                        if i != paragraph.start {
                                            ui.end_row();
                                        }
                                        modify_action = Self::modify_prompt(
                                            ui,
                                            goal,
                                            &mut focus_prompt,
                                            self.prompt_error,
                                        );
                                        ui.end_row();
                                    }
                                    let accepted = transcript::is_cut(w, &cuts);
                                    let removed = transcript::is_removed(w, &cuts);
                                    let source = self.transcript_sources[i];
                                    let ghost = active.is_some_and(|s| {
                                        source.is_some_and(|i| {
                                            transcript::is_cut(&self.words[i], &[s.cut])
                                        })
                                    });
                                    let selected =
                                        selection.as_ref().is_some_and(|range| range.contains(&i));
                                    let color = if ghost {
                                        REMOVAL
                                    } else if accepted {
                                        MINT
                                    } else if selected {
                                        VIOLET
                                    } else {
                                        TEXT
                                    };
                                    if !removed {
                                        let mut label =
                                            RichText::new(&w.text).size(19.0).color(color);
                                        let pending = self.pending_span(w).is_some();
                                        if pending {
                                            label = label
                                                .underline()
                                                .color(Color32::from_rgb(245, 186, 103));
                                        }
                                        if accepted
                                            || ghost
                                            || typing
                                                .as_ref()
                                                .is_some_and(|typing| typing.visible.contains(&i))
                                        {
                                            label = label.strikethrough();
                                        }
                                        if ghost {
                                            label = label.background_color(REMOVAL_BG);
                                        } else if playing_word == Some(i) {
                                            label = label.color(BG).background_color(MINT);
                                        } else if selected {
                                            label = label.background_color(GHOST);
                                        }
                                        if audition_position
                                            .is_some_and(|time| w.start <= time && time < w.end)
                                        {
                                            label = label.underline();
                                        }
                                        let response = ui
                                            .add(
                                                egui::Label::new(label)
                                                    .extend()
                                                    .sense(Sense::click_and_drag()),
                                            )
                                            .on_hover_cursor(egui::CursorIcon::Text);
                                        word_rects.push((i, response.rect));
                                        if ui.is_rect_visible(response.rect)
                                            && pointer.is_some_and(|pos| {
                                                ui.clip_rect().contains(pos)
                                                    && response.rect.contains(pos)
                                            })
                                        {
                                            hover = Some(i);
                                        }
                                        if pending {
                                            response.clone().on_hover_text(
                                                "Pending infill · omitted from WAV export",
                                            );
                                        }
                                        if response.clicked_by(egui::PointerButton::Primary) {
                                            let after = response
                                                .interact_pointer_pos()
                                                .is_some_and(|p| p.x > response.rect.center().x);
                                            click = Some((i, after));
                                        }
                                        if response.drag_started_by(egui::PointerButton::Primary) {
                                            let after = ui
                                                .input(|input| input.pointer.press_origin())
                                                .is_some_and(|p| p.x > response.rect.center().x);
                                            drag_start = Some(i + usize::from(after));
                                        }
                                    }
                                    if let Some(typing) = &mut typing
                                        && typing.visible.start == i + 1
                                        && typing.visible.is_empty()
                                        && (typing.trailing || i + 1 == self.transcript_words.len())
                                    {
                                        typing_field(ui, typing, &self.words);
                                    }
                                    if anchor == Some(i) {
                                        let gap = active.filter(|s| {
                                            source.is_some_and(|i| gap_tag_after(&self.words, i, s))
                                        });
                                        let marker = if let Some(s) = gap {
                                            let label = match s.kind {
                                                Kind::Pause => "pause",
                                                Kind::Breath => "breath",
                                                _ => "audio",
                                            };
                                            ui.label(
                                                RichText::new(format!(
                                                    "  {label} {:.1}s  ",
                                                    s.cut.duration()
                                                ))
                                                .color(REMOVAL)
                                                .background_color(REMOVAL_BG),
                                            )
                                            .rect
                                        } else {
                                            word_rects
                                                .last()
                                                .filter(|(index, _)| *index == i)
                                                .map_or(ui.cursor(), |(_, rect)| *rect)
                                        };
                                        suggestion_marker = Some(marker);
                                    }
                                    if tail == Some(i)
                                        && let Some(s) = active
                                    {
                                        ui.end_row();
                                        if let Some(anchor) = anchor {
                                            self.suggestion_preview(ui, s, anchor, i, &cuts);
                                        }
                                        ui.end_row();
                                    }
                                }
                            });
                            ui.add_space(18.0);
                        }
                    });
                });
                if let Some((marker, index)) = suggestion_marker.zip(badge_index) {
                    if ui.clip_rect().contains_rect(marker) {
                        self.suggestion_visible = active_index;
                    }
                    let hint = egui::Rect::from_center_size(
                        pos2(gutter + 19.0, marker.center().y),
                        vec2(38.0, 22.0),
                    );
                    if ui.is_rect_visible(hint) {
                        over_controls |= pointer.is_some_and(|pos| hint.contains(pos));
                        action = self.suggestion_badge(ui, hint, index);
                    }
                }
                if typing.is_none()
                    && self.prompt.is_none()
                    && modify_prompt.is_none()
                    && !self.agent_busy()
                    && let Some(scope) = selection.clone()
                    && let Some((_, rect)) = word_rects.iter().find(|(i, _)| scope.contains(i))
                {
                    if self.open_rewrite {
                        ui.scroll_to_rect(*rect, None);
                    }
                    self.rewrite_menu(ui, pos2(gutter + 50.0, rect.center().y), scope);
                } else {
                    self.open_rewrite = false;
                    self.rewrite_scope = None;
                }
                let caret_rect = caret_word
                    .and_then(|target| transcript::visible_rect(&word_rects, target.index));
                if let Some((target, &(i, rect))) = caret_word.zip(caret_rect)
                    && selection.is_none()
                {
                    let after = if i == target.index {
                        target.after
                    } else {
                        i < target.index
                    };
                    let x = if after {
                        rect.right() + 1.0
                    } else {
                        rect.left() - 1.0
                    };
                    ui.painter().line_segment(
                        [pos2(x, rect.top()), pos2(x, rect.bottom())],
                        Stroke::new(1.5_f32, VIOLET),
                    );
                }
                if jump && let Some(marker) = suggestion_marker {
                    ui.scroll_to_rect(marker, Some(Align::Center));
                } else if let Some((_, rect)) = playing_word
                    .or_else(|| caret_word.map(|target| target.index))
                    .and_then(|index| transcript::visible_rect(&word_rects, index))
                    && (reveal_caret
                        || (playing_word.is_some() && !ui.clip_rect().contains_rect(*rect)))
                {
                    ui.scroll_to_rect(*rect, None);
                }
            });
        self.typing = typing;
        self.word_rects = word_rects;
        if moved
            && action.is_none()
            && !over_controls
            && self.suggestion_menu.is_none()
            && self.typing.is_none()
            && self.prompt.is_none()
            && self.cursor.selection().is_none()
        {
            self.watch_hover_suggestion(hover, ui.ctx());
        }
        if let Some(action) = action {
            self.suggestion_action(action, ui.ctx());
        }
        if let Some(goal) = modify_prompt {
            self.prompt = Some(goal);
            self.focus_prompt = focus_prompt;
        }
        if modify_action.1 {
            self.prompt = None;
            self.modify_scope = None;
            self.prompt_error = None;
        } else if modify_action.0 {
            self.submit_agent(ui.ctx());
        }
        let shift = ui.input(|input| input.modifiers.shift);
        if let Some(start) = drag_start {
            self.transport.lock().unwrap().scrub = None;
            self.cursor.place(start, shift);
            self.watch_suggestion(None, true, ui.ctx());
            self.drag_selecting = true;
            self.token_selection = None;
            self.token_anchor = None;
        }
        if self.drag_selecting {
            if let Some(pointer) = ui.input(|input| input.pointer.interact_pos())
                && let Some((i, rect)) = self.word_rects.iter().min_by(|(_, a), (_, b)| {
                    a.distance_sq_to_pos(pointer)
                        .total_cmp(&b.distance_sq_to_pos(pointer))
                })
            {
                let after = pointer.x > rect.center().x;
                self.cursor
                    .place_with_affinity(i + usize::from(after), true, after);
            }
            self.drag_selecting = ui.input(|input| input.pointer.primary_down());
            ui.ctx().request_repaint();
        } else if let Some((i, after)) = click {
            self.token_anchor = self.transcript_sources[i].map(|source| self.words[source].start);
            self.token_selection = None;
            self.cursor
                .place_with_affinity(i + usize::from(after), shift, after);
            self.watch_caret_suggestion(ui.ctx());
            ui.ctx().request_repaint();
            if shift {
                self.transport.lock().unwrap().scrub = None;
            } else {
                return Some(i);
            }
        }
        None
    }

    fn inspector(&mut self, ui: &mut Ui) {
        panel().show(ui, |ui| {
            ui.set_width(ui.available_width());
            ui.label(caption("SUGGESTION QUEUE", VIOLET));
            ui.add_space(9.0);
            let pending = self.pending_reviews.len();
            ui.label(
                RichText::new(format!("{pending} to review"))
                    .size(26.0)
                    .strong(),
            );
            ui.add_space(12.0);
            ui.separator();
            ui.add_space(13.0);
            if let Some(i) = self.inline_suggestion() {
                let s = self.review_suggestion(i);
                let agent = self.agent_edits.get(&i).map(|review| &review.edit);
                ui.label(caption(format!("NEXT FIX  /  {:02}", i + 1), MUTED));
                ui.add_space(7.0);
                ui.label(
                    RichText::new(agent.map_or(s.kind.label(), |_| Kind::Agent.label()))
                        .size(22.0)
                        .color(VIOLET)
                        .strong(),
                );
                ui.label(
                    RichText::new(format!("{}  –  {}", clock(s.cut.start), clock(s.cut.end)))
                        .monospace()
                        .color(MUTED),
                );
                ui.add_space(8.0);
                ui.label(
                    RichText::new(
                        agent.map_or_else(|| s.kind.description(), |edit| edit.reason.as_str()),
                    )
                    .size(14.0)
                    .color(MUTED),
                );
                if let Some(warning) = agent.and_then(|edit| edit.warning) {
                    ui.label(RichText::new(warning).color(WARNING));
                }
                ui.add_space(16.0);
                if ui
                    .add_sized(
                        [ui.available_width(), 34.0],
                        egui::Button::new(
                            RichText::new("Tab    Apply & next")
                                .strong()
                                .color(PRIMARY_INK),
                        )
                        .fill(VIOLET),
                    )
                    .clicked()
                {
                    self.decide_suggestion(Decision::Accepted, ui.ctx());
                }
                ui.add_space(5.0);
                if ui
                    .add_sized(
                        [ui.available_width(), 28.0],
                        egui::Button::new("Esc    Skip"),
                    )
                    .clicked()
                {
                    self.decide_suggestion(Decision::Skipped, ui.ctx());
                }
                #[cfg(all(not(target_arch = "wasm32"), feature = "fish"))]
                if s.kind == Kind::Retake
                    && std::env::var_os("FISH_API_KEY").is_some()
                    && ui
                        .add_enabled(
                            self.fish.is_none(),
                            egui::Button::new("Send take to Fish Audio to infill"),
                        )
                        .clicked()
                {
                    self.fish_infill(ui.ctx(), s.cut);
                }
            } else if self.suggestion_snoozed_until.is_some() {
                if ui.button("Snoozed · Resume suggestions").clicked() {
                    self.suggestion_action(SuggestionAction::Resume, ui.ctx());
                }
            } else if pending > 0 {
                ui.label(RichText::new("Pause over the transcript for a suggestion.").color(MUTED));
            } else {
                ui.label(
                    RichText::new("Queue complete")
                        .size(21.0)
                        .color(MINT)
                        .strong(),
                );
                ui.label(
                    RichText::new("Listen back, make a manual cut, or export the edited take.")
                        .color(MUTED),
                );
            }
        });
        ui.add_space(13.0);
        panel().show(ui, |ui| {
            ui.set_width(ui.available_width());
            ui.label(caption("QUICK KEYS", MUTED));
            ui.add_space(9.0);
            for (key, label) in [
                ("Shift + Tab", "Previous fix"),
                ("Space", "Play / pause"),
                ("Ctrl + Z", "Undo"),
                (
                    if cfg!(target_os = "macos") {
                        "Cmd + I"
                    } else {
                        "Ctrl + I"
                    },
                    "Open agent",
                ),
                ("Shift + Arrow / Drag", "Select words"),
                ("Ctrl + A", "Select all"),
                ("Delete / Backspace", "Cut words"),
            ] {
                ui.horizontal(|ui| {
                    ui.label(RichText::new(key).monospace().color(VIOLET));
                    ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                        ui.label(label);
                    });
                });
            }
        });
    }
}

impl eframe::App for Editor {
    fn update(&mut self, ctx: &Context, _frame: &mut eframe::Frame) {
        self.finish_save();
        self.poll_source(ctx);
        #[cfg(not(target_arch = "wasm32"))]
        {
            if let Some(joins) = self.prepared.try_iter().last() {
                self.cache = joins;
            }
            self.poll_codec();
            self.poll_agent();
        }
        #[cfg(all(not(target_arch = "wasm32"), feature = "fish"))]
        if let Some(result) = self.fish.as_ref().and_then(|job| job.try_recv().ok()) {
            self.status = match result {
                Ok(()) => "Exported Fish infill to tab-audio-infill.wav".to_owned(),
                Err(e) => format!("Fish infill failed: {e}"),
            };
            self.fish = None;
        }
        let playback_word = self.follow_playback();
        self.refresh_suggestion();
        self.advance_suggestion(self.suggestion_time(ctx), ctx);
        self.shortcuts(ctx);
        self.suggestion_feedback_prompt(ctx);
        #[cfg(target_arch = "wasm32")]
        let speech_word = self.poll_speech(ctx);
        #[cfg(not(target_arch = "wasm32"))]
        let speech_word: Option<usize> = None;
        let (position, playing, preview_word, auditioning) = {
            let t = self.transport.lock().unwrap();
            let position = t.scrub.as_ref().map_or(t.position, |scrub| scrub.position);
            (
                self.timeline_audio().time(position as usize),
                t.playing,
                t.scrub.as_ref().map(|scrub| scrub.word),
                t.stop.is_some(),
            )
        };
        if playing || preview_word.is_some() {
            ctx.request_repaint_after(Duration::from_millis(24));
        }
        egui::CentralPanel::default()
            .frame(Frame::new().fill(BG).inner_margin(Margin::same(24)))
            .show(ctx, |ui| {
                ui.horizontal(|ui| {
                    ui.label(
                        RichText::new("◈  TAB AUDIO")
                            .size(19.0)
                            .color(VIOLET)
                            .strong(),
                    );
                    ui.label(caption(" /  LOCAL AUDIO STUDIO", MUTED));
                    ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                        if ui
                            .add_enabled(
                                self.can_preview(),
                                egui::Button::new(
                                    RichText::new("Export WAV  ↗").color(SUCCESS_INK).strong(),
                                )
                                .fill(MINT),
                            )
                            .clicked()
                        {
                            self.export();
                        }
                        #[cfg(target_arch = "wasm32")]
                        if ui.button("Export edit dataset").clicked() {
                            self.export_dataset();
                        }
                    });
                });
                ui.add_space(16.0);
                ui.separator();
                ui.add_space(13.0);
                ui.horizontal_wrapped(|ui| self.source_controls(ui));
                if let Some(error) = &self.source_error {
                    ui.label(RichText::new(error).color(WARNING));
                }
                ui.label(RichText::new(&self.title).size(34.0).strong());
                ui.horizontal_wrapped(|ui| self.save_controls(ui));
                ui.add_space(12.0);
                panel().show(ui, |ui| {
                    ui.horizontal(|ui| {
                        if ui
                            .add_enabled(
                                self.playback_available() && self.can_preview(),
                                egui::Button::new(if playing { "Pause" } else { "Play" }),
                            )
                            .clicked()
                        {
                            self.toggle();
                        }
                        ui.label(
                            RichText::new(format!(
                                "{}  /  {}",
                                clock(position),
                                clock(self.timeline_audio().duration())
                            ))
                            .monospace()
                            .color(MUTED),
                        );
                        if preview_word.is_some() {
                            ui.label(caption("WORD PREVIEW", VIOLET));
                        }
                        ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                            let cuts = self.cuts().len();
                            ui.label(caption(
                                format!(
                                    "{cuts} CUTS  •  {}",
                                    if self.codec_busy {
                                        "DECODING".into()
                                    } else {
                                        self.codec.to_string().to_uppercase()
                                    }
                                ),
                                MINT,
                            ));
                        });
                    });
                    ui.add_space(8.0);
                    self.waveform(ui, position);
                    #[cfg(not(target_arch = "wasm32"))]
                    {
                        ui.add_space(11.0);
                        self.codec_strip(ui, position);
                    }
                });
                ui.add_space(15.0);
                let bottom = ui.available_height() - 34.0;
                ui.horizontal_top(|ui| {
                    let inspector_width = (ui.available_width() * 0.29).clamp(235.0, 315.0);
                    let left_width = ui.available_width() - inspector_width - 14.0;
                    ui.allocate_ui_with_layout(
                        vec2(left_width, bottom),
                        Layout::top_down(Align::Min),
                        |ui| {
                            ui.set_width(left_width);
                            panel().show(ui, |ui| {
                                ui.set_width(ui.available_width());
                                self.agent_prompt(ui);
                                ui.label(caption("TRANSCRIPT  /  CLICK ANY WORD TO PLAY", MUTED));
                                ui.add_space(16.0);
                                if self.transcript_words.is_empty() && self.typing.is_none() {
                                    ui.label(
                                        RichText::new("No transcript for this audio.").color(MUTED),
                                    );
                                } else if let Some(index) = self.transcript(
                                    ui,
                                    auditioning.then_some(position),
                                    speech_word
                                        .or(preview_word)
                                        .or(playback_word.filter(|_| playing && !auditioning)),
                                    (bottom - 65.0).max(70.0),
                                ) {
                                    self.preview_clicked_word(index);
                                }
                            });
                        },
                    );
                    ui.add_space(6.0);
                    ui.allocate_ui_with_layout(
                        vec2(inspector_width, bottom),
                        Layout::top_down(Align::Min),
                        |ui| {
                            egui::ScrollArea::vertical()
                                .id_salt("inspector")
                                .max_height(bottom.max(80.0))
                                .auto_shrink([false, true])
                                .show(ui, |ui| self.inspector(ui));
                        },
                    );
                });
                if !self.status.is_empty() || self.feedback.error.is_some() {
                    ui.add_space(11.0);
                }
                if !self.status.is_empty() {
                    ui.label(RichText::new(&self.status).color(MUTED).size(13.0));
                }
                if let Some(error) = &self.feedback.error {
                    ui.label(
                        RichText::new(format!("Some edit feedback could not be saved: {error}"))
                            .color(WARNING)
                            .size(13.0),
                    );
                }
            });
    }
}

fn panel() -> Frame {
    Frame::new()
        .inner_margin(Margin::same(15))
        .fill(SURFACE)
        .corner_radius(20)
        .stroke(Stroke::new(1.0_f32, BORDER))
}

fn caption(text: impl Into<String>, color: Color32) -> RichText {
    RichText::new(text).size(12.0).color(color).strong()
}

fn clock(seconds: f64) -> String {
    let centis = (seconds.max(0.0) * 100.0) as u64;
    format!(
        "{:02}:{:02}.{:02}",
        centis / 6000,
        (centis / 100) % 60,
        centis % 100
    )
}

#[cfg(all(test, not(target_arch = "wasm32")))]
mod tests {
    use super::*;

    #[test]
    fn waveform_seeks_on_click_and_drag_through_release() {
        let mut editor = editor_with_wrapped_transcript();
        let ctx = Context::default();
        let mut render = |events| {
            let mut rect = egui::Rect::NOTHING;
            let _ = ctx.run(
                egui::RawInput {
                    events,
                    ..Default::default()
                },
                |ctx| {
                    egui::CentralPanel::default().show(ctx, |ui| {
                        rect = egui::Rect::from_min_size(
                            ui.cursor().min,
                            vec2(ui.available_width(), 69.0),
                        );
                        let position = editor.transport.lock().unwrap().position / 1_000.0;
                        editor.waveform(ui, position);
                    });
                },
            );
            (rect, editor.transport.lock().unwrap().position)
        };
        let (rect, _) = render(vec![]);
        let point = |fraction| pos2(rect.left() + rect.width() * fraction, rect.center().y);
        let button = |pos, pressed| egui::Event::PointerButton {
            pos,
            button: egui::PointerButton::Primary,
            pressed,
            modifiers: Modifiers::NONE,
        };
        let center = point(0.5);
        render(vec![
            egui::Event::PointerMoved(center),
            button(center, true),
        ]);
        assert_eq!(render(vec![button(center, false)]).1, 1_500.0);

        render(vec![button(center, true)]);
        let moved = point(0.75);
        assert_eq!(render(vec![egui::Event::PointerMoved(moved)]).1, 2_250.0);
        let outside = point(1.1);
        assert_eq!(
            render(vec![
                egui::Event::PointerMoved(outside),
                button(outside, false),
            ])
            .1,
            3_000.0
        );
    }

    #[test]
    fn transcript_dispatches_plain_clicks_for_playback_but_not_shift_clicks() {
        let mut editor = editor_with_wrapped_transcript();
        let ctx = Context::default();
        let render = |editor: &mut Editor, events, modifiers| {
            let mut clicked_word = None;
            let _ = ctx.run(
                egui::RawInput {
                    events,
                    modifiers,
                    ..Default::default()
                },
                |ctx| {
                    egui::CentralPanel::default().show(ctx, |ui| {
                        clicked_word = editor.transcript(ui, None, None, 200.0);
                    });
                },
            );
            clicked_word
        };
        assert_eq!(render(&mut editor, vec![], Modifiers::NONE), None);
        for (index, shift, expected) in [(1, false, Some(1)), (1, false, Some(1)), (2, true, None)]
        {
            let rect = editor.word_rects[index].1;
            let pos = pos2(rect.center().x + rect.width() / 4.0, rect.center().y);
            let modifiers = Modifiers {
                shift,
                ..Modifiers::NONE
            };
            let button = |pressed| egui::Event::PointerButton {
                pos,
                button: egui::PointerButton::Primary,
                pressed,
                modifiers,
            };
            assert_eq!(
                render(
                    &mut editor,
                    vec![egui::Event::PointerMoved(pos), button(true)],
                    modifiers,
                ),
                None
            );
            assert_eq!(
                render(&mut editor, vec![button(false)], modifiers),
                expected
            );
            assert_eq!(
                editor.cursor.target(editor.transcript_words.len()),
                Some(transcript::CaretWord { index, after: true })
            );
        }
        assert_eq!(editor.cursor.selection(), Some(2..3));
    }

    #[test]
    fn shift_home_and_end_extend_selection_without_seeking_playback() {
        let mut editor = editor_with_wrapped_transcript();
        for (key, range) in [(Key::Home, 0..1), (Key::End, 1..2)] {
            {
                let mut t = editor.transport.lock().unwrap();
                t.playing = true;
                t.position = 1_501.0;
                t.last_played = Some(1_500.0);
            }
            editor.cursor.place(1, false);
            editor.move_caret(key, true, false);
            assert_eq!(editor.follow_playback(), Some(1));
            assert_eq!(editor.cursor.selection(), Some(range));
            let t = editor.transport.lock().unwrap();
            assert!(t.playing);
            assert_eq!(t.position, 1_501.0);
            assert_eq!(t.last_played, Some(1_500.0));
        }
    }

    #[test]
    fn home_and_end_seek_continuous_playback_without_using_the_old_played_word() {
        let mut editor = editor_with_wrapped_transcript();
        for (key, frame, index, after) in
            [(Key::End, 1_750.0, 1, true), (Key::Home, 250.0, 0, false)]
        {
            {
                let mut t = editor.transport.lock().unwrap();
                t.playing = true;
                t.position = 1_501.0;
                t.last_played = Some(1_500.0);
            }
            assert_eq!(editor.follow_playback(), Some(1));
            editor.move_caret(key, false, false);
            assert_eq!(editor.follow_playback(), None);
            assert_eq!(
                editor.cursor.target(editor.words.len()),
                Some(transcript::CaretWord { index, after })
            );
            let t = editor.transport.lock().unwrap();
            assert!(t.playing);
            assert_eq!(t.position, frame);
            assert!(t.scrub.is_none());
        }
    }

    fn editor_with_wrapped_transcript() -> Editor {
        let words: Vec<_> = (0..3)
            .map(|i| Word {
                text: i.to_string(),
                start: i as f64 + 0.25,
                end: i as f64 + 0.75,
                paragraph: 0,
            })
            .collect();
        let mut editor = Editor::new(
            &Context::default(),
            Arc::new(Audio::mono(vec![0.0; 3_000], 1_000)),
            words,
            vec![],
            "Test".into(),
            false,
            #[cfg(feature = "whisper")]
            None,
        );
        drop(editor.stream.take());
        editor.word_rects = (0..3)
            .map(|i| {
                let (x, y) = ((i % 2) as f32 * 24.0, (i / 2) as f32 * 20.0);
                (i, egui::Rect::from_min_size(pos2(x, y), vec2(20.0, 12.0)))
            })
            .collect();
        editor
    }

    fn detector_reviews(kinds: &[Kind]) -> Editor {
        let mut editor = editor_with_wrapped_transcript();
        let cut = Cut {
            start: 0.25,
            end: 0.75,
        };
        editor.suggestions = kinds
            .iter()
            .enumerate()
            .map(|(i, &kind)| {
                let shift = if kinds.len() == 4 && i == 3 {
                    0.5
                } else {
                    i as f64 * 0.5
                };
                Suggestion {
                    takes: None,
                    kind,
                    cut: Cut {
                        start: cut.start + shift,
                        end: cut.end + shift,
                    },
                }
            })
            .collect();
        editor.session = Session::new(kinds.len());
        editor.detector_proposals = kinds
            .iter()
            .map(|&kind| {
                let edit = editor.feedback_edit(cut, Source::Detector, Some(kind), None);
                editor.feedback.suggest(edit)
            })
            .collect();
        editor.refresh_reviews();
        editor
    }

    #[test]
    fn shown_suggestion_survives_hovering_away_from_the_transcript() {
        let mut editor = detector_reviews(&[Kind::Filler]);
        let ctx = Context::default();
        editor.watch_hover_suggestion(Some(0), &ctx);
        editor.advance_suggestion(SUGGESTION_IDLE.as_secs_f64(), &ctx);
        assert_eq!(editor.inline_suggestion(), Some(0));
        editor.watch_hover_suggestion(None, &ctx);
        assert_eq!(editor.inline_suggestion(), Some(0));
        editor.watch_caret_suggestion(&ctx);
        assert_eq!(editor.inline_suggestion(), None);
    }

    #[test]
    fn tab_ranking_uses_live_feedback_and_preserves_original_order_for_ties() {
        let mut editor = detector_reviews(&[Kind::Pause, Kind::Filler, Kind::Pause, Kind::Filler]);
        let ctx = Context::default();
        assert_eq!(editor.pending_reviews, [0, 1, 2, 3]);
        editor.decide(Decision::Accepted, &ctx);
        assert_eq!(editor.pending_reviews, [2, 1, 3]);
        assert_eq!(editor.session.focus, Some(2));
        editor.advance_suggestion(SUGGESTION_DELAY.as_secs_f64(), &ctx);
        editor.suggestion_ready = true;
        editor.previous_suggestion();
        assert_eq!(editor.session.focus, Some(3));
        editor.history(false);
        assert_eq!(editor.pending_reviews, [0, 1, 2, 3]);
        assert_eq!(editor.session.focus, Some(0));
        editor.history(true);
        assert_eq!(editor.pending_reviews, [2, 1, 3]);
        assert_eq!(editor.session.focus, Some(2));
    }

    #[test]
    fn draft_only_review_keeps_source_audio_available_through_history() {
        let mut editor = detector_reviews(&[Kind::Filler]);
        editor.decide_suggestion(Decision::AcceptedDraft, &Context::default());
        assert_eq!(editor.session.decisions, [Decision::AcceptedDraft]);
        assert!(editor.cuts().is_empty());
        editor.history(false);
        assert_eq!(editor.session.decisions, [Decision::Pending]);
        editor.history(true);
        assert_eq!(editor.session.decisions, [Decision::AcceptedDraft]);
        assert!(editor.cuts().is_empty());
    }

    #[test]
    fn suppressed_reviews_stay_pending_and_return_on_undo() {
        let mut editor = detector_reviews(&[Kind::Breath; 6]);
        let ctx = Context::default();
        for _ in 0..5 {
            editor.decide(Decision::Skipped, &ctx);
        }
        assert!(editor.pending_reviews.is_empty());
        assert_eq!(editor.session.focus, None);
        assert_eq!(editor.session.decisions[5], Decision::Pending);
        assert!(editor.cuts().is_empty());
        editor.decide(Decision::Accepted, &ctx);
        editor.history(false);
        assert_eq!(editor.pending_reviews, [4, 5]);
        assert_eq!(editor.session.focus, Some(4));
        editor.history(true);
        assert!(editor.pending_reviews.is_empty());
        assert_eq!(editor.session.focus, None);

        editor.apply_review(Ok(agent::Review {
            codec: Codec::Crossfade,
            track: None,
            source: "Offline planner",
            edits: vec![agent::Edit {
                cut: editor.suggestions[5].cut,
                reason: "test".into(),
                warning: Some("seam"),
            }],
            note: None,
        }));
        assert_eq!(editor.pending_reviews, [5]);
        assert_eq!(editor.session.focus, Some(5));
    }

    #[test]
    fn explicit_review_shows_its_first_result_without_waiting_for_idle() {
        let mut editor = detector_reviews(&[Kind::Filler, Kind::Pause]);
        let ctx = Context::default();
        editor.watch_suggestion(Some(0), true, &ctx);
        editor.delay_suggestion(&ctx);
        editor.apply_review(Ok(agent::Review {
            codec: Codec::Crossfade,
            track: None,
            source: "Offline planner",
            edits: vec![agent::Edit {
                cut: editor.suggestions[1].cut,
                reason: "test".into(),
                warning: None,
            }],
            note: None,
        }));
        assert_eq!(editor.inline_suggestion(), Some(1));
        editor.advance_suggestion(SUGGESTION_IDLE.as_secs_f64(), &ctx);
        assert_eq!(editor.inline_suggestion(), Some(1));
    }

    #[test]
    fn selecting_all_hides_an_explicit_review_without_rejecting_it() {
        let mut editor = detector_reviews(&[Kind::Filler]);
        editor.apply_review(Ok(agent::Review {
            codec: Codec::Crossfade,
            track: None,
            source: "Offline planner",
            edits: vec![agent::Edit {
                cut: editor.suggestions[0].cut,
                reason: "test".into(),
                warning: None,
            }],
            note: None,
        }));
        assert_eq!(editor.suggestion_spot, None);
        assert_eq!(editor.inline_suggestion(), Some(0));
        let ctx = Context::default();
        let _ = ctx.run(
            egui::RawInput {
                events: [(Key::A, Modifiers::COMMAND), (Key::Escape, Modifiers::NONE)]
                    .into_iter()
                    .map(|(key, modifiers)| egui::Event::Key {
                        key,
                        physical_key: None,
                        pressed: true,
                        repeat: false,
                        modifiers,
                    })
                    .collect(),
                ..Default::default()
            },
            |ctx| editor.shortcuts(ctx),
        );
        assert_eq!(editor.inline_suggestion(), None);
        assert_eq!(editor.session.decisions[0], Decision::Pending);
    }

    #[test]
    fn manual_cut_updates_the_model_even_without_pending_suggestions() {
        let mut editor = detector_reviews(&[]);
        let cut = Cut {
            start: 0.75,
            end: 1.25,
        };
        let edit = editor.feedback_edit(cut, Source::ManualTranscript, None, None);
        let before = editor.decision_model.score(&edit);
        editor.manual_cut(cut, Source::ManualTranscript, &Context::default());
        let after = editor.decision_model.score(&edit);
        assert!(after > before);
        assert_eq!(editor.session.focus, None);
        editor.history(false);
        assert_eq!(editor.decision_model.score(&edit), before);
        editor.history(true);
        assert_eq!(editor.decision_model.score(&edit), after);
    }

    #[test]
    fn waveform_peaks_follow_spliced_audio_and_restore_on_undo() {
        let mut editor = editor_with_wrapped_transcript();
        let mut audio = Audio::mono(vec![0.0; 3_000], 1_000);
        audio.frames[500] = [1.0; 2];
        editor.peaks = waveform_peaks(&audio);
        editor.audio = Arc::new(audio);
        let original = editor.peaks.clone();
        editor.begin_typing("0".into());
        editor.decide_typing(Decision::Accepted);
        assert_ne!(editor.peaks, original);
        assert_eq!(editor.peaks.iter().filter(|&&peak| peak > 0.0).count(), 2);
        assert_eq!(editor.timeline_to_source(0.75), 0.25);
        editor.history(false);
        assert_eq!(editor.peaks, original);
    }

    #[test]
    fn crossfade_agent_review_keeps_exact_cut_and_survives_fallback_codec_switch() {
        let mut editor = editor_with_wrapped_transcript();
        let wider = Cut {
            start: 0.25,
            end: 0.8,
        };
        let proposed = Cut {
            start: 0.3,
            end: 0.77,
        };
        editor.suggestions.push(Suggestion {
            takes: None,
            kind: Kind::Filler,
            cut: wider,
        });
        editor.session = Session::new(1);
        editor.begin_typing("novel".into());
        editor.decide_typing(Decision::Accepted);
        editor.choose_codec(Codec::Mimi);
        let track = Arc::new(
            TokenTrack::new(
                crate::codec::Spec {
                    sample_rate: 1000,
                    hop: 500,
                    codebooks: 1,
                    vocabulary: 2,
                },
                3000,
                vec![vec![0]; 6],
            )
            .unwrap(),
        );
        assert_eq!(track.range(wider), track.range(proposed));
        editor.codec_track = Some(track);
        let request = editor.agent_request("remove filler".into(), 0..3, false);
        editor.apply_review(Ok(agent::Review {
            codec: request.codec,
            track: request.track,
            source: "Offline planner",
            edits: vec![agent::Edit {
                cut: proposed,
                reason: "test".into(),
                warning: None,
            }],
            note: None,
        }));
        assert_eq!(editor.session.focus, Some(1));
        assert_eq!(editor.agent_edits[&1].codec, Codec::Crossfade);
        editor.choose_codec(Codec::SpeechTokenizer);
        assert!(editor.agent_edits.contains_key(&1));
        editor.session.focus = Some(1);
        editor.decide_suggestion(Decision::Accepted, &Context::default());
        let [cut] = editor.cuts()[..] else {
            panic!("expected one accepted cut")
        };
        assert_eq!((cut.start, cut.end), (proposed.start, proposed.end));
    }

    #[test]
    fn agent_request_uses_crossfade_when_inserts_disable_the_token_codec() {
        let mut editor = editor_with_wrapped_transcript();
        editor.begin_typing("novel".into());
        editor.decide_typing(Decision::Accepted);
        editor.choose_codec(Codec::Mimi);
        let request = editor.agent_request("remove filler".into(), 0..3, false);
        assert_eq!(request.codec, Codec::Crossfade);
        assert!(request.track.is_none());
    }

    #[test]
    fn suggestion_button_decision_leaves_the_typing_draft_open() {
        let mut editor = editor_with_wrapped_transcript();
        editor.suggestions.push(Suggestion {
            takes: None,
            kind: Kind::Filler,
            cut: Cut {
                start: 0.25,
                end: 0.75,
            },
        });
        editor.session = Session::new(1);
        editor.detector_proposals.push(0);
        editor.begin_typing("draft".into());
        editor.decide_suggestion(Decision::Skipped, &Context::default());
        assert_eq!(editor.session.decisions[0], Decision::Skipped);
        assert_eq!(editor.typing.as_ref().unwrap().text, "draft");
        assert!(editor.session.typing.is_empty());
    }

    #[test]
    fn typing_field_renders_at_end_after_the_last_word_is_cut() {
        let mut editor = editor_with_wrapped_transcript();
        editor.session.add_manual(Cut {
            start: 2.25,
            end: 2.75,
        });
        editor.move_caret(Key::End, false, true);
        editor.begin_typing("draft".into());
        let ctx = Context::default();
        let _ = ctx.run(egui::RawInput::default(), |ctx| {
            egui::CentralPanel::default().show(ctx, |ui| {
                editor.transcript(ui, None, None, 300.0);
            });
        });
        assert!(ctx.memory(|memory| memory.focused().is_some()));
    }

    #[test]
    fn typing_from_a_closed_draft_preserves_key_order_even_with_old_widget_state() {
        let mut editor = editor_with_wrapped_transcript();
        editor.cursor.place_with_affinity(3, false, true);
        let ctx = Context::default();
        let mut frame = |events| {
            let _ = ctx.run(
                egui::RawInput {
                    events,
                    ..Default::default()
                },
                |ctx| {
                    editor.shortcuts(ctx);
                    egui::CentralPanel::default().show(ctx, |ui| {
                        editor.transcript(ui, None, None, 300.0);
                    });
                },
            );
            editor.typing.as_ref().map(|typing| typing.text.clone())
        };
        assert_eq!(
            frame(vec![egui::Event::Text("old".into())]).as_deref(),
            Some("old")
        );
        let key = |key| {
            [true, false]
                .into_iter()
                .map(|pressed| egui::Event::Key {
                    key,
                    physical_key: None,
                    pressed,
                    repeat: false,
                    modifiers: Modifiers::NONE,
                })
                .collect()
        };
        frame(key(Key::Home));
        assert_eq!(frame(key(Key::Escape)), None);
        for (letter, expected) in [("m", "m"), ("a", "ma"), ("y", "may")] {
            assert_eq!(
                frame(vec![egui::Event::Text(letter.into())]).as_deref(),
                Some(expected)
            );
        }
        assert_eq!(frame(key(Key::Escape)), None);
        assert_eq!(
            frame(
                ["M", "a", "y"]
                    .map(|ch| egui::Event::Text(ch.into()))
                    .to_vec()
            )
            .as_deref(),
            Some("May")
        );
    }

    #[test]
    fn typing_before_or_after_an_insert_respects_the_caret_edge() {
        let mut editor = editor_with_wrapped_transcript();
        editor.begin_typing("first second".into());
        editor.decide_typing(Decision::Accepted);
        editor.cursor.place(1, false);
        editor.begin_typing("before".into());
        editor.decide_typing(Decision::Accepted);
        editor.cursor.place_with_affinity(1, false, true);
        editor.begin_typing("after".into());
        editor.decide_typing(Decision::Accepted);
        let words: Vec<_> = editor
            .transcript_words
            .iter()
            .map(|word| word.text.as_str())
            .collect();
        assert_eq!(words, ["first", "after", "before", "second", "0", "1", "2"]);
    }

    #[test]
    fn agent_refuses_selection_containing_only_inserted_words() {
        let mut editor = editor_with_wrapped_transcript();
        editor.begin_typing("novel".into());
        editor.decide_typing(Decision::Accepted);
        editor.cursor.place(0, false);
        editor.cursor.place(1, true);
        assert_eq!(editor.transcript_sources[0], None);
        editor.prompt = Some("remove filler".into());
        editor.submit_agent(&Context::default());
        assert!(editor.agent_job.is_none());
        assert_eq!(editor.prompt.as_deref(), Some("remove filler"));
        assert_eq!(
            editor.prompt_error,
            Some("Select at least one original transcript word for the agent.")
        );
    }

    #[test]
    fn inline_review_waits_after_edits_and_revalidates_pending_suggestions() {
        let mut editor = editor_with_wrapped_transcript();
        editor.suggestions = editor
            .words
            .iter()
            .map(|word| Suggestion {
                takes: None,
                cut: Cut {
                    start: word.start,
                    end: word.end,
                },
                kind: Kind::Filler,
            })
            .collect();
        editor.session = Session::new(editor.suggestions.len());
        editor.detector_proposals = vec![0; editor.suggestions.len()];
        let ctx = Context::default();
        editor.refresh_suggestion();
        assert_eq!(editor.inline_suggestion(), None);
        editor.watch_suggestion(Some(2), false, &ctx);
        editor.advance_suggestion(0.9, &ctx);
        assert_eq!(editor.inline_suggestion(), None);
        editor.advance_suggestion(1.0, &ctx);
        assert_eq!(editor.inline_suggestion(), Some(2));
        editor.watch_suggestion(None, false, &ctx);
        assert_eq!(editor.inline_suggestion(), None);
        editor.cursor.place(0, false);
        editor.watch_caret_suggestion(&ctx);
        editor.advance_suggestion(1.0, &ctx);
        assert_eq!(editor.inline_suggestion(), Some(0));
        editor.suggestion_action(SuggestionAction::GoToOrAccept, &ctx);
        editor.suggestion_visible = Some(0);
        editor.suggestion_action(SuggestionAction::GoToOrAccept, &ctx);
        let next = editor.session.focus.unwrap();
        assert_eq!(editor.inline_suggestion(), None);
        editor.decide(Decision::Accepted, &ctx);
        assert_eq!(editor.session.decisions[next], Decision::Pending);

        editor.advance_suggestion(SUGGESTION_DELAY.as_secs_f64(), &ctx);
        assert_eq!(editor.inline_suggestion(), None);
        editor.advance_suggestion(1.0, &ctx);
        let near = editor.inline_suggestion().unwrap();
        editor.manual_cut(editor.suggestions[near].cut, Source::ManualTranscript, &ctx);
        assert_eq!(editor.inline_suggestion(), None);
        editor.advance_suggestion(1.0, &ctx);
        assert!(
            editor
                .inline_suggestion()
                .is_some_and(|index| index != near)
        );
        editor.history(false);
        editor.previous_suggestion();
        assert_eq!(editor.inline_suggestion(), Some(near));
        editor.begin_typing("new".into());
        assert_eq!(editor.inline_suggestion(), None);
    }

    #[test]
    fn rewrite_shortcut_requires_the_platform_command_modifier() {
        for (modifiers, expected) in [
            (Modifiers::COMMAND, Some((Shortcut::Rewrite, false))),
            (Modifiers::NONE, None),
            (Modifiers::COMMAND.plus(Modifiers::SHIFT), None),
        ] {
            assert_eq!(
                Shortcut::from_event(&egui::Event::Key {
                    key: Key::Period,
                    physical_key: None,
                    pressed: true,
                    repeat: false,
                    modifiers,
                }),
                expected
            );
        }
    }

    #[test]
    fn modify_receives_text_arriving_in_the_same_frame_as_the_click() {
        let ctx = Context::default();
        let mut editor = editor_with_wrapped_transcript();
        editor.cursor.place(0, false);
        editor.cursor.place(1, true);
        editor.open_rewrite = true;
        let mut frame = |events| {
            let output = ctx.run(
                egui::RawInput {
                    events,
                    ..Default::default()
                },
                |ctx| {
                    editor.shortcuts(ctx);
                    egui::CentralPanel::default().show(ctx, |ui| {
                        editor.transcript(ui, None, None, 300.0);
                    });
                },
            );
            (
                editor
                    .rewrite_modify_button
                    .and_then(|id| ctx.read_response(id))
                    .map(|response| response.rect.center()),
                editor.prompt.clone(),
                editor.typing.is_some(),
                output.platform_output.ime.is_some(),
            )
        };
        frame(vec![]);
        let (button, _, _, _) = frame(vec![]);
        let pos = button.unwrap();
        let mouse = |pressed| egui::Event::PointerButton {
            pos,
            button: egui::PointerButton::Primary,
            pressed,
            modifiers: Modifiers::NONE,
        };
        frame(vec![egui::Event::PointerMoved(pos), mouse(true)]);
        let (_, prompt, typing, ime) = frame(vec![mouse(false), egui::Event::Text("T".into())]);
        assert_eq!(prompt.as_deref(), Some("T"));
        assert!(!typing);
        assert!(ime);
        let (_, prompt, _, _) = frame(vec![egui::Event::Text("ighten".into())]);
        assert_eq!(prompt.as_deref(), Some("Tighten"));
    }

    #[test]
    fn modify_publishes_ime_in_the_click_frame_when_opened_during_layout() {
        let ctx = Context::default();
        let mut editor = editor_with_wrapped_transcript();
        editor.cursor.place(0, false);
        editor.cursor.place(1, true);
        editor.open_rewrite = true;
        let mut frame = |events| {
            let output = ctx.run(
                egui::RawInput {
                    events,
                    ..Default::default()
                },
                |ctx| {
                    egui::CentralPanel::default().show(ctx, |ui| {
                        editor.transcript(ui, None, None, 300.0);
                    });
                },
            );
            (
                editor.rewrite_modify_button,
                editor.prompt.clone(),
                output.platform_output.ime,
            )
        };
        frame(vec![]);
        let (button, _, _) = frame(vec![]);
        let pos = ctx.read_response(button.unwrap()).unwrap().rect.center();
        let mouse = |pressed| egui::Event::PointerButton {
            pos,
            button: egui::PointerButton::Primary,
            pressed,
            modifiers: Modifiers::NONE,
        };
        frame(vec![egui::Event::PointerMoved(pos), mouse(true)]);
        let (_, prompt, ime) = frame(vec![mouse(false)]);
        assert_eq!(prompt.as_deref(), Some(""));
        assert!(
            ime.is_some(),
            "the web text agent needs IME output before the click returns"
        );
        let (_, prompt, _) = frame(vec![egui::Event::Text("Tighten".into())]);
        assert_eq!(prompt.as_deref(), Some("Tighten"));
    }

    #[test]
    fn staged_deletion_does_not_open_rewrite_for_its_previous_selection() {
        let mut editor = editor_with_wrapped_transcript();
        editor.cursor.place(2, false);
        editor.cursor.place(3, true);
        editor.stage_typing(2..3, false, String::new());
        editor.open_rewrite = true;
        let ctx = Context::default();
        let _ = ctx.run(egui::RawInput::default(), |ctx| {
            egui::CentralPanel::default().show(ctx, |ui| {
                editor.transcript(ui, None, None, 300.0);
            });
        });
        assert!(editor.rewrite_scope.is_none());
        assert!(!editor.open_rewrite);
        assert!(editor.prompt.is_none());
    }

    #[test]
    fn undoing_a_typed_edit_returns_tab_to_the_visible_suggestion() {
        let mut editor = editor_with_wrapped_transcript();
        editor.suggestions.push(Suggestion {
            takes: None,
            kind: Kind::Filler,
            cut: Cut {
                start: 2.25,
                end: 2.75,
            },
        });
        editor.session = Session::new(1);
        editor.detector_proposals.push(0);
        let ctx = Context::default();
        editor.begin_typing("draft".into());
        editor.decide(Decision::Accepted, &ctx);
        editor.history(false);
        editor.watch_suggestion(Some(2), true, &ctx);
        editor.advance_suggestion(1.0, &ctx);
        assert_eq!(editor.inline_suggestion(), Some(0));
        editor.history(true);
        assert_eq!(editor.session.typing[0], Decision::Accepted);
        editor.history(false);
        editor.decide(Decision::Accepted, &ctx);
        assert_eq!(editor.session.decisions[0], Decision::Accepted);
        assert_eq!(editor.session.typing[0], Decision::Pending);
    }

    #[test]
    fn gutter_jumps_before_accepting_and_snooze_blocks_decisions() {
        let mut editor = editor_with_wrapped_transcript();
        editor.suggestions.push(Suggestion {
            takes: None,
            kind: Kind::Filler,
            cut: Cut {
                start: 2.25,
                end: 2.75,
            },
        });
        editor.session = Session::new(1);
        editor.detector_proposals.push(0);
        let ctx = Context::default();
        editor.suggestion_ready = true;
        editor.token_anchor = Some(0.25);
        editor.token_selection = Some((1, 3));
        editor.suggestion_action(SuggestionAction::GoToOrAccept, &ctx);
        assert_eq!(editor.cursor.caret, 2);
        assert_eq!(editor.token_anchor, None);
        assert_eq!(editor.token_selection, None);
        assert_eq!(editor.jump_suggestion, Some(0));
        assert_eq!(editor.session.decisions[0], Decision::Pending);
        editor.suggestion_action(SuggestionAction::Snooze, &ctx);
        editor.decide_suggestion(Decision::Skipped, &ctx);
        assert_eq!(editor.session.decisions[0], Decision::Pending);
        editor.advance_suggestion(SUGGESTION_SNOOZE.as_secs_f64(), &ctx);
        assert_eq!(editor.inline_suggestion(), Some(0));
        editor.suggestion_visible = Some(0);
        editor.suggestion_action(SuggestionAction::GoToOrAccept, &ctx);
        assert_eq!(editor.session.decisions[0], Decision::Accepted);
    }

    #[test]
    fn gutter_badge_paints_icons_without_font_glyphs() {
        let mut editor = editor_with_wrapped_transcript();
        let ctx = Context::default();
        for (snoozed, strokes, text) in [(false, 4, vec!["Tab"]), (true, 2, vec![])] {
            editor.suggestion_snoozed_until = snoozed.then_some(5.0);
            let frame = ctx.run(egui::RawInput::default(), |ctx| {
                egui::CentralPanel::default().show(ctx, |ui| {
                    let (rect, _) = ui.allocate_exact_size(vec2(38.0, 22.0), Sense::hover());
                    editor.suggestion_badge(ui, rect, 0);
                });
            });
            let mut painted_text = Vec::new();
            let mut line_count = 0;
            for shape in &frame.shapes {
                match &shape.shape {
                    egui::Shape::Text(shape) => painted_text.push(shape.galley.text()),
                    egui::Shape::LineSegment { .. } => line_count += 1,
                    _ => {}
                }
            }
            assert_eq!(painted_text, text);
            assert_eq!(line_count, strokes);
        }
    }

    #[test]
    fn feedback_keeps_original_proposal_after_accepting_or_reopening() {
        let mut editor = editor_with_wrapped_transcript();
        let ctx = Context::default();
        editor.suggestions.push(Suggestion {
            takes: None,
            kind: Kind::Filler,
            cut: Cut {
                start: 0.25,
                end: 0.75,
            },
        });
        editor.session = Session::new(1);
        editor.detector_proposals.push(9);
        editor.suggestion_ready = true;
        editor.suggestion_action(SuggestionAction::Feedback, &ctx);
        editor.decide_suggestion(Decision::Accepted, &ctx);
        editor.history(false);
        editor.detector_proposals[0] = 10;
        editor.suggestion_ready = true;
        editor.suggestion_action(SuggestionAction::Feedback, &ctx);
        assert_eq!(editor.suggestion_feedback.as_ref().unwrap().proposal_id, 9);
    }

    #[test]
    fn pause_after_a_cut_jumps_to_the_next_visible_word_before_accepting() {
        let mut editor = editor_with_wrapped_transcript();
        let ctx = Context::default();
        let pause = Suggestion {
            takes: None,
            kind: Kind::Pause,
            cut: Cut {
                start: 0.8,
                end: 1.2,
            },
        };
        editor.suggestions.push(pause);
        editor.session = Session::new(1);
        editor.detector_proposals.push(0);
        assert_eq!(editor.suggestion_anchor(pause), Some(0));
        editor.session.add_manual(Cut {
            start: 0.25,
            end: 0.75,
        });
        editor.refresh_suggestion();
        assert_eq!(editor.suggestion_anchor(pause), Some(1));
        editor.suggestion_ready = true;
        editor.suggestion_action(SuggestionAction::GoToOrAccept, &ctx);
        assert_eq!(editor.cursor.caret, 1);
        assert_eq!(editor.session.decisions[0], Decision::Pending);
        let _ = ctx.run(egui::RawInput::default(), |ctx| {
            egui::CentralPanel::default().show(ctx, |ui| {
                editor.transcript(ui, None, None, 300.0);
            });
        });
        assert_eq!(editor.suggestion_visible, Some(0));
        editor.suggestion_action(SuggestionAction::GoToOrAccept, &ctx);
        assert_eq!(editor.session.decisions[0], Decision::Accepted);
    }

    #[test]
    fn suggestion_preview_uses_the_affected_sentence() {
        let words = ["First.", "Then", "um,", "go!", "Another."]
            .into_iter()
            .map(|text| Word {
                text: text.into(),
                start: 0.0,
                end: 0.0,
                paragraph: 0,
            })
            .collect::<Vec<_>>();
        assert_eq!(sentence_range(&words, 2, 2), 1..4);
        assert_eq!(sentence_range(&words, 2, 4), 1..5);
    }

    #[test]
    fn prediction_prefers_transcript_context_and_never_crosses_paragraphs() {
        let words = [
            "I", "heard", "birds", "here", "They", "heard", "bells", "too",
        ]
        .into_iter()
        .enumerate()
        .map(|(i, text)| Word {
            text: text.into(),
            start: i as f64,
            end: i as f64 + 0.5,
            paragraph: i / 4,
        })
        .collect::<Vec<_>>();
        assert_eq!(
            predict_suffix(&words, "They heard ").as_deref(),
            Some("bells too")
        );
        assert_eq!(
            predict_suffix(&words, "I heard b").as_deref(),
            Some("irds here")
        );
        assert_eq!(predict_suffix(&words, "here "), None);
        assert_eq!(predict_suffix(&words, "unseen "), None);
    }

    #[test]
    fn ghost_completion_fits_without_accepting_hidden_or_partial_words() {
        let fits = |limit| move |text: &str| text.chars().count() <= limit;
        assert_eq!(fitting_completion(" birds flew", fits(9)), Some(" birds"));
        assert_eq!(fitting_completion("irds flew", fits(5)), Some("irds"));
        assert_eq!(fitting_completion(" birds flew", fits(5)), None);
        assert_eq!(fitting_completion(" 鳥 flew", fits(2)), Some(" 鳥"));
    }

    #[test]
    fn typing_is_dirty_and_saved_splices_and_pending_words_round_trip() {
        let mut editor = editor_with_wrapped_transcript();
        editor.session = Session::new(0);
        editor.typing_proposals.clear();
        editor.update_plan(None);
        let original = editor.checkpoint();
        editor.save = Save::new(original.clone());
        editor.begin_typing("skip".into());
        editor.decide_typing(Decision::Skipped);
        assert!(matches!(editor.save.state, save::State::Clean));
        editor.begin_typing("0 pending".into());
        editor.decide_typing(Decision::Accepted);
        editor.cursor.place(1, false);
        editor.begin_typing("before".into());
        editor.decide_typing(Decision::Accepted);
        assert!(matches!(editor.save.state, save::State::Dirty));

        let mut json = String::new();
        let checkpoint = editor.checkpoint();
        let ctx = Context::default();
        let _ = ctx.run(
            egui::RawInput {
                events: vec![egui::Event::Key {
                    key: Key::S,
                    physical_key: None,
                    pressed: true,
                    repeat: false,
                    modifiers: Modifiers::COMMAND,
                }],
                ..Default::default()
            },
            |ctx| {
                editor.begin_typing("unaccepted draft".into());
                editor.shortcuts(ctx);
            },
        );
        assert!(matches!(editor.save.state, save::State::Saving(_)));
        editor.save.finish(&checkpoint, |pending| {
            json = serde_json::to_string(pending).unwrap();
            Ok(())
        });
        assert!(matches!(editor.save.state, save::State::Saved));
        let checkpoint: Checkpoint = serde_json::from_str(&json).unwrap();
        let mut reopened = Session::new(0);
        let edits = checkpoint
            .restore(&mut reopened, &editor.audio, &[], &mut BTreeMap::new())
            .unwrap();
        assert_eq!(reopened.typing, [Decision::Accepted; 2]);
        let timeline = Timeline::new(&editor.audio, edits.iter().enumerate()).unwrap();
        assert_eq!(
            timeline
                .inserts
                .iter()
                .map(|span| (span.text.as_str(), span.pending))
                .collect::<Vec<_>>(),
            [("0", false), ("before", true), ("pending", true)]
        );

        editor.typing = None;
        editor.history(false);
        assert!(matches!(editor.save.state, save::State::Dirty));
        editor.history(true);
        assert!(matches!(editor.save.state, save::State::Clean));
    }

    #[test]
    fn restored_inserts_follow_timestamps_when_transcript_word_indices_change() {
        let mut editor = editor_with_wrapped_transcript();
        editor.cursor.place(1, false);
        editor.begin_typing("pending".into());
        editor.decide_typing(Decision::Accepted);
        let previous_frame = editor.timeline.as_ref().unwrap().inserts[0].frames.start;
        let saved = editor.checkpoint();
        let mut session = Session::new(0);
        let mut proposals = saved
            .restore(&mut session, &editor.audio, &[], &mut BTreeMap::new())
            .unwrap();
        editor.words.insert(
            1,
            Word {
                text: "earlier".into(),
                start: 0.8,
                end: 1.2,
                paragraph: 0,
            },
        );
        align_restored_typing(&mut proposals, &editor.audio, &editor.words);
        editor.typing_proposals = proposals;
        editor.session = session;
        editor.update_plan(None);
        assert_eq!(editor.transcript_words[1].text, "earlier");
        assert_eq!(editor.transcript_words[2].text, "pending");
        assert_eq!(editor.transcript_words[3].text, "1");
        assert_eq!(
            editor.timeline.as_ref().unwrap().inserts[0].frames.start,
            previous_frame
        );
    }

    #[test]
    fn undoing_the_last_insert_invalidates_stale_reviews_without_losing_redo() {
        let mut editor = editor_with_wrapped_transcript();
        editor.begin_typing("pending".into());
        editor.decide_typing(Decision::Accepted);
        editor.choose_codec(Codec::SpeechTokenizer);
        editor.apply_review(Ok(agent::Review {
            codec: Codec::Crossfade,
            track: None,
            source: "Offline planner",
            edits: vec![agent::Edit {
                cut: Cut {
                    start: 1.25,
                    end: 1.75,
                },
                reason: "test".into(),
                warning: None,
            }],
            note: None,
        }));
        editor.history(false);
        assert!(editor.timeline.is_none());
        assert!(editor.agent_edits.is_empty());
        assert_eq!(editor.session.decisions, [Decision::Skipped]);
        editor.history(true);
        assert!(editor.timeline.is_some());
        assert_eq!(editor.session.typing, [Decision::Accepted]);
    }

    #[test]
    fn undo_redo_through_a_codec_change_keeps_the_agent_cut_review() {
        let ctx = Context::default();
        for decision in [Decision::Accepted, Decision::Skipped] {
            let mut editor = editor_with_wrapped_transcript();
            editor.begin_typing("pending".into());
            editor.decide_typing(Decision::Accepted);
            editor.choose_codec(Codec::SpeechTokenizer);
            let cut = Cut {
                start: 1.25,
                end: 1.75,
            };
            editor.apply_review(Ok(agent::Review {
                codec: Codec::Crossfade,
                track: None,
                source: "Offline planner",
                edits: vec![agent::Edit {
                    cut,
                    reason: "test".into(),
                    warning: None,
                }],
                note: None,
            }));
            let index = editor.session.focus.unwrap();
            let proposal_id = editor.agent_edits[&index].proposal_id;
            editor.decide_suggestion(Decision::Accepted, &ctx);
            editor.history(false);
            editor.history(false);
            assert_eq!(editor.effective_codec(), Codec::SpeechTokenizer);
            assert_eq!(editor.session.focus, None);
            editor.history(true);
            editor.history(true);
            assert_eq!(editor.effective_codec(), Codec::Crossfade);
            assert_eq!(editor.cuts(), [cut]);
            editor.history(false);
            assert_eq!(editor.session.focus, Some(index));
            assert_eq!(editor.agent_edits[&index].proposal_id, proposal_id);
            editor.decide_suggestion(decision, &ctx);
            assert_eq!(editor.session.decisions[index], decision);

            editor.history(false);
            editor.agent_edits.remove(&index);
            editor.decide_suggestion(decision, &ctx);
            assert_eq!(editor.session.decisions[index], Decision::Skipped);
            assert_eq!(editor.session.focus, None);
        }
    }

    #[test]
    fn saved_codec_fallback_remains_armed_until_the_last_insert_is_removed() {
        let mut editor = editor_with_wrapped_transcript();
        editor.codec = Codec::SpeechTokenizer;
        editor.restoring_codec = true;
        editor.begin_typing("pending".into());
        editor.decide_typing(Decision::Accepted);
        assert!(!editor.codec_busy);
        assert!(editor.restoring_codec);
        editor.cursor.place(0, false);
        editor.cursor.place(1, true);
        editor.manual(false, true, &Context::default());
        editor.decide_typing(Decision::Accepted);
        assert!(editor.timeline.is_none());
        assert!(editor.codec_busy);
        let (results, receiver) = mpsc::channel();
        editor.codec_worker.results = receiver;
        results
            .send((
                editor.codec_revision,
                codec::ResultEvent::Error("model not found".into()),
            ))
            .unwrap();
        editor.poll_codec();
        assert_eq!(editor.codec, Codec::Crossfade);
        assert!(editor.can_preview());
        assert!(
            editor
                .write_timeline(&mut std::io::Cursor::new(Vec::new()))
                .is_ok()
        );
    }

    #[test]
    fn restored_codec_error_falls_back_to_crossfade_with_the_saved_cuts() {
        let mut editor = editor_with_wrapped_transcript();
        let cut = Cut {
            start: 0.25,
            end: 0.75,
        };
        editor.session.add_manual(cut);
        editor.codec = Codec::SpeechTokenizer;
        editor.restoring_codec = true;
        editor.codec_busy = true;
        editor.save = Save::new(editor.checkpoint());
        let (results, receiver) = mpsc::channel();
        editor.codec_worker.results = receiver;
        results
            .send((
                editor.codec_revision,
                codec::ResultEvent::Error("model not found".into()),
            ))
            .unwrap();

        editor.poll_codec();

        assert_eq!(editor.codec, Codec::Crossfade);
        assert!(editor.can_preview());
        assert!(editor.status.contains("model not found"));
        assert!(!editor.restoring_codec);
        assert!(!editor.codec_busy);
        assert_eq!(editor.cuts(), [cut]);
        assert_eq!(editor.transport.lock().unwrap().plan.0.len(), 1);
        assert!(matches!(editor.save.state, save::State::Clean));
    }

    #[test]
    fn waveform_boundaries_cover_long_clips_in_order() {
        let frames = 408 * 48_000 + 1;
        let boundaries: Vec<_> = (0..=WAVEFORM_BUCKETS)
            .map(|i| waveform_boundary(frames, i))
            .collect();
        assert_eq!(boundaries[0], 0);
        assert_eq!(boundaries[WAVEFORM_BUCKETS], frames);
        assert!(boundaries.windows(2).all(|pair| pair[1] > pair[0]));
        for (i, boundary) in boundaries.into_iter().enumerate() {
            assert_eq!(
                boundary as u64,
                frames as u64 * i as u64 / WAVEFORM_BUCKETS as u64
            );
        }
    }

    #[test]
    fn opening_audio_replaces_the_current_session_only_on_success() {
        let ctx = Context::default();
        let mut editor = Editor::new(
            &ctx,
            Arc::new(Audio::mono(vec![0.0; 48_000], 48_000)),
            vec![],
            vec![],
            "Before".into(),
            false,
            #[cfg(feature = "whisper")]
            None,
        );
        editor.session.add_manual(Cut {
            start: 0.0,
            end: 0.1,
        });
        editor.seek(0.5);
        let (send, job) = mpsc::channel();
        send.send(Ok(input::Event::Cancelled)).ok().unwrap();
        editor.source_input = AudioInput::Pending(job, AudioAction::Import);
        editor.poll_source(&ctx);
        assert_eq!(editor.title, "Before");
        assert_eq!(editor.cuts().len(), 1);

        let (send, job) = mpsc::channel();
        send.send(Ok(input::Event::Ready(input::Take {
            audio: Audio::mono(vec![0.5; 24_000], 48_000),
            title: "After".into(),
        })))
        .ok()
        .unwrap();
        editor.source_input = AudioInput::Pending(job, AudioAction::Import);
        editor.poll_source(&ctx);
        assert_eq!(editor.title, "After");
        assert_eq!(editor.audio.duration(), 0.5);
        assert_eq!(editor.transport.lock().unwrap().position, 0.0);
        assert!(editor.cuts().is_empty());
        assert!(!editor.session.undo());
    }

    #[test]
    fn redo_of_agent_decision_preserves_agent_review_order() {
        let mut session = Session::new(4);
        let is_agent = |i: &usize| matches!(*i, 1 | 3);
        session.focus = Some(1);
        session.decide(Decision::Accepted);
        prioritize_agent_reviews(&mut session, 1, is_agent);
        assert_eq!(session.focus, Some(3));
        assert!(session.undo());
        let Some(Change::Decision(index, _)) = session.redo() else {
            panic!("expected an agent decision");
        };
        assert_eq!(session.focus, Some(2));
        prioritize_agent_reviews(&mut session, index, is_agent);
        assert_eq!(session.focus, Some(3));
    }

    #[test]
    fn engine_switch_clears_stale_agent_edits_but_preserves_detector_suggestions() {
        let cut = Cut {
            start: 1.0,
            end: 2.0,
        };
        let suggestions = [
            Suggestion {
                takes: None,
                kind: Kind::Agent,
                cut,
            },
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
        session.decisions[2] = Decision::Accepted;
        let mut reviews = (0..suggestions.len())
            .map(|i| {
                (
                    i,
                    ReviewedEdit {
                        codec: Codec::Crossfade,
                        retake: false,
                        planner: "Offline planner",
                        proposal_id: i as u64,
                        edit: agent::Edit {
                            cut,
                            reason: "test".into(),
                            warning: None,
                        },
                    },
                )
            })
            .collect();
        assert_eq!(
            clear_stale_agent_edits(Codec::Mimi, &suggestions, &mut session, &mut reviews, false,),
            (true, false)
        );
        assert_eq!(
            session.decisions,
            [Decision::Skipped, Decision::Pending, Decision::Accepted]
        );
        assert_eq!(session.focus, Some(1));
        assert_eq!(reviews.keys().copied().collect::<Vec<_>>(), [2]);
    }

    #[test]
    fn tab_shortcuts_ignore_repeat_and_keep_rapid_presses_in_order() {
        let event = |key, repeat, modifiers| egui::Event::Key {
            key,
            physical_key: None,
            pressed: true,
            repeat,
            modifiers,
        };
        let mut events = vec![
            event(Key::Tab, false, Modifiers::NONE),
            event(Key::Tab, true, Modifiers::NONE),
            event(Key::Tab, false, Modifiers::SHIFT),
            event(Key::Tab, false, Modifiers::NONE),
            event(Key::Escape, false, Modifiers::NONE),
            event(Key::Z, false, Modifiers::CTRL.plus(Modifiers::COMMAND)),
            event(Key::A, false, Modifiers::NONE),
        ];
        assert_eq!(
            Shortcut::consume(&mut events),
            [
                Shortcut::Accept,
                Shortcut::Previous,
                Shortcut::Accept,
                Shortcut::Skip,
                Shortcut::Undo,
            ]
        );
        assert_eq!(events.len(), 1);
    }

    #[test]
    fn agent_uses_platform_command_modifier_only() {
        let event = |modifiers| egui::Event::Key {
            key: Key::I,
            physical_key: None,
            pressed: true,
            repeat: false,
            modifiers,
        };
        for modifier in [Modifiers::CTRL, Modifiers::MAC_CMD] {
            assert_eq!(
                Shortcut::from_event(&event(modifier.plus(Modifiers::COMMAND))),
                Some((Shortcut::Agent, false))
            );
        }
        assert_eq!(Shortcut::from_event(&event(Modifiers::NONE)), None);
    }

    #[test]
    fn save_uses_platform_command_modifier_and_ignores_repeat() {
        let event = |modifiers, repeat| egui::Event::Key {
            key: Key::S,
            physical_key: None,
            pressed: true,
            repeat,
            modifiers,
        };
        let mut events = vec![event(Modifiers::NONE, false)];
        for modifier in [Modifiers::CTRL, Modifiers::MAC_CMD] {
            let command = modifier.plus(Modifiers::COMMAND);
            events.extend([event(command, false), event(command, true)]);
        }
        assert_eq!(
            Shortcut::consume(&mut events),
            [Shortcut::Save, Shortcut::Save]
        );
        assert_eq!(events, [event(Modifiers::NONE, false)]);
    }
}

fn gap_tag_after(words: &[Word], i: usize, s: &Suggestion) -> bool {
    matches!(s.kind, Kind::Pause | Kind::Breath | Kind::Agent)
        && words[i].end <= s.cut.start
        && words.get(i + 1).is_some_and(|next| next.start >= s.cut.end)
}
