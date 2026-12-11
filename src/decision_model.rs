use crate::{
    edit::Kind,
    feedback::{Action, Edit, Source},
};
use serde::{Deserialize, Serialize};

const FEATURES: usize = 15;
const STEP: f64 = 0.25;
const L2: f64 = 0.01;

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Serialize)]
struct State {
    weights: [f64; FEATURES],
    updates: u64,
}

#[derive(Default)]
pub struct DecisionModel {
    state: State,
    undo: Vec<State>,
    redo: Vec<State>,
    storage: Option<Storage>,
}

impl DecisionModel {
    #[cfg(not(test))]
    pub fn load() -> Self {
        Self::with_storage(Storage::local())
    }

    fn with_storage(storage: Option<Storage>) -> Self {
        let state = storage
            .as_ref()
            .and_then(Storage::read)
            .and_then(|json| serde_json::from_str::<State>(&json).ok())
            .filter(|state| state.weights.iter().all(|w| w.abs() <= 1.0 / L2))
            .unwrap_or_default();
        Self {
            state,
            storage,
            ..Self::default()
        }
    }

    pub fn score(&self, edit: &Edit) -> f64 {
        self.predict(&features(edit))
    }

    fn predict(&self, features: &[f64; FEATURES]) -> f64 {
        let logit: f64 = self
            .state
            .weights
            .iter()
            .zip(features)
            .map(|(w, x)| w * x)
            .sum();
        1.0 / (1.0 + (-logit).exp())
    }

    pub fn has_feedback(&self) -> bool {
        self.state.updates > 0
    }

    pub fn should_suppress(&self, score: f64) -> bool {
        self.state.updates >= 5 && score < 0.25
    }

    pub fn observe(&mut self, action: Action, edit: &Edit) {
        let target = match action {
            Action::Accept | Action::Manual => 1.0,
            Action::Skip => 0.0,
            Action::Suggest | Action::Undo | Action::Feedback => return,
        };
        self.undo.push(self.state);
        self.clear_redo();
        if edit.effective_cut.end <= edit.effective_cut.start {
            return;
        }
        let features = features(edit);
        let error = target - self.predict(&features);
        for (w, x) in self.state.weights.iter_mut().zip(features) {
            *w += STEP * (error * x - L2 * *w);
        }
        self.state.updates = self.state.updates.saturating_add(1);
        self.save();
    }

    pub fn undo(&mut self) {
        if let Some(state) = self.undo.pop() {
            self.redo.push(std::mem::replace(&mut self.state, state));
            self.save();
        }
    }

    pub fn redo(&mut self) {
        if let Some(state) = self.redo.pop() {
            self.undo.push(std::mem::replace(&mut self.state, state));
            self.save();
        }
    }

    pub fn clear_redo(&mut self) {
        self.redo.clear();
    }

    fn save(&self) {
        if let Some(storage) = &self.storage
            && let Ok(json) = serde_json::to_string(&self.state)
        {
            storage.write(&json);
        }
    }
}

fn features(edit: &Edit) -> [f64; FEATURES] {
    let mut values = [0.0; FEATURES];
    values[0] = 1.0;
    if let Some(kind) = edit.kind {
        values[match kind {
            Kind::Filler => 1,
            Kind::Pause => 2,
            Kind::Breath => 3,
            Kind::Retake => 4,
            Kind::Agent => 5,
        }] = 1.0;
    }
    values[match edit.source {
        Source::Detector => 6,
        Source::Agent => 7,
        Source::ManualTranscript => 8,
        Source::ManualToken => 9,
    }] = 1.0;
    values[10] = unit(edit.effective_cut.duration() / 2.0);
    values[11] = unit(edit.effective_cut.start / edit.context.recording_duration);
    values[12] = edit.context.transcript.overlapping_words.min(8) as f64 / 8.0;
    values[13] = f64::from(edit.seam_warning.unwrap_or(false));
    values[14] = edit.context.prior_cuts.min(20) as f64 / 20.0;
    values
}

fn unit(value: f64) -> f64 {
    if value.is_finite() {
        value.clamp(0.0, 1.0)
    } else {
        0.0
    }
}

#[cfg(not(target_arch = "wasm32"))]
struct Storage(std::path::PathBuf);

#[cfg(not(target_arch = "wasm32"))]
impl Storage {
    #[cfg(not(test))]
    fn local() -> Option<Self> {
        let path = match std::env::var_os("TAB_AUDIO_DECISION_MODEL") {
            Some(path) => path.into(),
            None => std::env::home_dir()?.join(".tab-audio/decision-model.json"),
        };
        Some(Self(path))
    }

    fn read(&self) -> Option<String> {
        std::fs::read_to_string(&self.0).ok()
    }

    fn write(&self, json: &str) {
        let Some(parent) = self.0.parent() else {
            return;
        };
        if std::fs::create_dir_all(parent).is_err() {
            return;
        }
        let staging = self.0.with_extension(format!("{}.tmp", std::process::id()));
        if std::fs::write(&staging, json)
            .and_then(|()| std::fs::rename(&staging, &self.0))
            .is_err()
        {
            let _ = std::fs::remove_file(staging);
        }
    }
}

#[cfg(target_arch = "wasm32")]
struct Storage(web_sys::Storage);

#[cfg(target_arch = "wasm32")]
impl Storage {
    const KEY: &str = "tab-audio-decision-model:v1";

    #[cfg(not(test))]
    fn local() -> Option<Self> {
        web_sys::window()?.local_storage().ok().flatten().map(Self)
    }

    fn read(&self) -> Option<String> {
        self.0.get_item(Self::KEY).ok().flatten()
    }

    fn write(&self, json: &str) {
        let _ = self.0.set_item(Self::KEY, json);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        edit::Cut,
        feedback::{Context, TranscriptContext},
    };

    fn edit(kind: Kind) -> Edit {
        let cut = Cut {
            start: 1.0,
            end: 2.0,
        };
        Edit {
            source: Source::Detector,
            kind: Some(kind),
            planner: None,
            seam_warning: None,
            requested_cut: cut,
            effective_cut: cut,
            codec: Default::default(),
            context: Context {
                recording_duration: 10.0,
                playhead: 0.0,
                prior_cuts: 0,
                transcript: TranscriptContext::new(&[], cut),
                token_frames: None,
            },
        }
    }

    #[test]
    fn accepts_and_manual_cuts_raise_scores_while_skips_lower_them() {
        let pause = edit(Kind::Pause);
        let filler = edit(Kind::Filler);
        let mut model = DecisionModel::default();
        assert_eq!(model.score(&pause), 0.5);
        assert_eq!(model.score(&filler), 0.5);
        model.observe(Action::Accept, &pause);
        assert!(model.score(&pause) > model.score(&filler));
        assert!(model.score(&filler) > 0.5);

        let accepted = model.score(&pause);
        model.observe(Action::Skip, &pause);
        assert!(model.score(&pause) < accepted);

        let mut manual = edit(Kind::Pause);
        manual.kind = None;
        manual.source = Source::ManualToken;
        let before = model.score(&manual);
        model.observe(Action::Manual, &manual);
        assert!(model.score(&manual) > before);
    }

    #[test]
    fn zero_length_cuts_do_not_train_but_keep_undo_and_redo_aligned() {
        let cut = edit(Kind::Pause);
        let mut insertion = cut.clone();
        insertion.source = Source::ManualTranscript;
        insertion.kind = None;
        insertion.requested_cut.end = insertion.requested_cut.start;
        insertion.effective_cut = insertion.requested_cut;

        for action in [Action::Accept, Action::Skip] {
            let mut model = DecisionModel::default();
            model.observe(Action::Accept, &cut);
            let learned = model.state;
            model.observe(Action::Skip, &cut);
            assert_ne!(model.state, learned);
            model.undo();

            model.observe(action, &insertion);
            assert_eq!(model.state, learned);
            model.redo();
            assert_eq!(model.state, learned);
            model.undo();
            assert_eq!(model.state, learned);
            model.undo();
            assert_eq!(model.state, State::default());
            model.redo();
            assert_eq!(model.state, learned);
            model.redo();
            assert_eq!(model.state, learned);
        }
    }

    #[test]
    fn suppression_waits_for_feedback_and_undo_restores_exact_states() {
        let edit = edit(Kind::Breath);
        let mut model = DecisionModel::default();
        model.undo();
        model.redo();
        assert!(!model.should_suppress(0.0));
        for _ in 0..4 {
            model.observe(Action::Skip, &edit);
            assert!(!model.should_suppress(0.0));
        }
        let before = model.state;
        model.observe(Action::Skip, &edit);
        let skipped = model.state;
        assert!(model.should_suppress(model.score(&edit)));
        assert!(!model.should_suppress(0.25));
        model.undo();
        assert_eq!(model.state, before);
        assert!(!model.should_suppress(model.score(&edit)));
        model.redo();
        assert_eq!(model.state, skipped);
        model.undo();
        model.observe(Action::Accept, &edit);
        let accepted = model.state;
        model.redo();
        assert_eq!(model.state, accepted);
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn file_round_trip_persists_updates_and_missing_or_corrupt_state_starts_fresh() {
        let dir = std::env::temp_dir().join(format!("tab-audio-decision-{}", std::process::id()));
        let path = dir.join("decision-model.json");
        let load = || DecisionModel::with_storage(Some(Storage(path.clone())));
        let mut model = load();
        let edit = edit(Kind::Retake);
        assert_eq!(model.state, State::default());
        model.observe(Action::Accept, &edit);
        let accepted = load();
        assert_eq!(accepted.state.updates, 1);
        assert!((accepted.score(&edit) - model.score(&edit)).abs() < 1e-15);
        model.undo();
        assert_eq!(load().state, State::default());
        model.redo();
        assert_eq!(load().state, accepted.state);
        std::fs::write(&path, "{interrupted").unwrap();
        assert_eq!(load().state, State::default());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
