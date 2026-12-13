use super::bridge::UiEditor;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct BrowserEditor(UiEditor);

#[wasm_bindgen]
impl BrowserEditor {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Result<BrowserEditor, JsValue> {
        UiEditor::new()
            .map(Self)
            .map_err(|error| JsValue::from_str(&error))
    }

    pub fn snapshot(&mut self) -> String {
        self.0.snapshot()
    }

    pub fn transport(&mut self) -> String {
        self.0.transport()
    }

    pub fn recording_feedback(&self) -> JsValue {
        self.0.recording_feedback()
    }

    pub fn command(&mut self, action: &str) {
        self.0.command(action);
    }

    pub fn set_codec(&mut self, codec: &str) -> Result<(), JsValue> {
        self.0
            .set_codec(codec)
            .map_err(|error| JsValue::from_str(&error))
    }

    pub fn alignment_audio(&self, revision: u32) -> Result<Vec<f32>, String> {
        self.0.alignment_audio(revision)
    }

    pub fn score_audio(
        &self,
        revision: u32,
        index: usize,
        clip: usize,
    ) -> Result<Vec<f32>, String> {
        self.0.score_audio(revision, index, clip)
    }

    pub fn apply_alignment(&mut self, revision: u32, json: &str) -> Result<(), String> {
        self.0.apply_alignment(revision, json)
    }

    pub fn finish_save(&mut self) {
        self.0.finish_save();
    }

    pub fn review_suggestion(&mut self, index: usize, accept: bool, draft_only: bool) -> bool {
        self.0.review_suggestion_in_scope(index, accept, draft_only)
    }

    pub fn seek(&mut self, time: f64) {
        self.0.seek(time);
    }

    pub fn jump_word(&mut self, index: usize) {
        self.0.jump_word(index);
    }

    pub fn plan_input(&self, goal: String, scope: Option<String>) -> Result<String, String> {
        self.0.plan_input(goal, scope.as_deref())
    }

    pub fn plan(
        &mut self,
        goal: String,
        proposals: Option<String>,
        scope: Option<String>,
    ) -> Result<Vec<u32>, String> {
        self.0
            .plan_in_scope(goal, proposals.as_deref(), scope.as_deref())
    }

    pub fn completion(&self, text: &str) -> Option<String> {
        self.0.completion(text)
    }

    pub fn rewrite(&mut self, indexes: Vec<u32>, goal: Option<String>) -> Option<String> {
        self.0.rewrite(indexes, goal)
    }

    pub fn open_feedback(&mut self, index: usize) -> bool {
        self.0.open_feedback(index)
    }

    pub fn save_feedback(&mut self, note: String) -> Option<String> {
        self.0.save_feedback(note)
    }

    pub fn cancel_feedback(&mut self) {
        self.0.cancel_feedback();
    }

    pub fn pause(&mut self) {
        self.0.pause();
    }

    pub fn set_transcript(&mut self, parts: Option<String>) -> Result<(), JsValue> {
        self.0
            .set_transcript(parts)
            .map_err(|error| JsValue::from_str(&error))
    }
}
