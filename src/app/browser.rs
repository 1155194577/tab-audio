use super::*;
use serde_json::json;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct BrowserEditor {
    editor: Editor,
    ctx: Context,
    dragging: bool,
}

#[wasm_bindgen]
impl BrowserEditor {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Result<BrowserEditor, JsValue> {
        let (audio, words, title) =
            crate::demo().map_err(|error| JsValue::from_str(&error.to_string()))?;
        crate::edit::validate(&words, audio.duration()).map_err(JsValue::from_str)?;
        let suggestions = crate::edit::suggestions(&words, |gap| {
            audio.breath_in(gap, |gap| audio.energy_speech(gap))
        });
        let ctx = Context::default();
        let editor = Editor::new(&ctx, Arc::new(audio), words, suggestions, title);
        Ok(Self {
            editor,
            ctx,
            dragging: false,
        })
    }

    pub fn snapshot(&mut self) -> String {
        let e = &mut self.editor;
        if !matches!(e.save.state, save::State::Saving(_)) {
            e.poll_source(&self.ctx);
        }
        let (source, source_message) = match &e.source_input {
            AudioInput::Idle => ("idle", None),
            AudioInput::Recording(_) => ("recording", None),
            AudioInput::Pending(_, action) => ("pending", Some(action.label())),
        };
        let (save_state, save_error) = match &e.save.state {
            save::State::Clean => ("clean", None),
            save::State::Dirty => ("dirty", None),
            save::State::Saving(_) => ("saving", None),
            save::State::Saved => ("saved", None),
            save::State::Failed(error) => ("failed", Some(error.as_str())),
        };
        let cuts = e.cuts();
        let removed: Vec<_> = e
            .words
            .iter()
            .map(|word| transcript::is_removed(word, &cuts))
            .collect();
        let cut_words: Vec<_> = e
            .words
            .iter()
            .map(|word| transcript::is_cut(word, &cuts))
            .collect();
        let suggestions: Vec<_> = e
            .suggestions
            .iter()
            .zip(&e.session.decisions)
            .enumerate()
            .map(|(i, (s, decision))| {
                let agent = e.agent_edits.get(&i).map(|review| &review.edit);
                let reason =
                    agent.map_or_else(|| s.kind.description(), |edit| edit.reason.as_str());
                json!({
                    "kind": if agent.is_some() { Kind::Agent } else { s.kind },
                    "label": if agent.is_some() { Kind::Agent.label() } else { s.kind.label() },
                    "cut": e.display_cut(s.cut),
                    "reason": reason,
                    "warning": agent.and_then(|edit| edit.warning),
                    "gapAfter": (0..e.words.len()).find(|&i| gap_tag_after(&e.words, i, s)),
                    "decision": match decision {
                        Decision::Pending => "pending",
                        Decision::Accepted => "accepted",
                        Decision::Skipped => "skipped",
                    },
                })
            })
            .collect();
        json!({
            "title": e.title, "duration": e.audio.duration(), "words": e.words,
            "removed": removed, "cutWords": cut_words, "cuts": cuts, "peaks": e.peaks,
            "suggestions": suggestions, "focus": e.session.focus,
            "selection": e.cursor.selection(), "status": e.status,
            "source": source, "sourceMessage": source_message, "sourceError": e.source_error,
            "saveState": save_state, "canSave": e.save.can_save(), "saveError": save_error,
            "playbackAvailable": e.playback_available(), "feedbackError": e.feedback.error,
        })
        .to_string()
    }

    pub fn transport(&mut self) -> String {
        let e = &mut self.editor;
        let playback_word = if self.dragging {
            e.playback_target()
                .and_then(|word| (!word.after).then_some(word.index))
        } else {
            e.follow_playback()
        };
        let caret = e.cursor.target(e.words.len()).map(|word| {
            json!({
                "index": word.index, "after": word.after,
            })
        });
        let t = e.transport.lock().unwrap();
        let position = t.scrub.as_ref().map_or(t.position, |scrub| scrub.position);
        let preview_word = t.scrub.as_ref().map(|scrub| scrub.word);
        let auditioning = t.stop.is_some();
        json!({
            "position": e.audio.time(position as usize),
            "playing": t.playing,
            "auditioning": auditioning,
            "previewWord": preview_word,
            "playingWord": preview_word.or(playback_word.filter(|_| t.playing && !auditioning)),
            "caret": caret,
        })
        .to_string()
    }

    pub fn command(&mut self, action: &str) {
        let e = &mut self.editor;
        match action {
            "import" => e.change_source(&self.ctx, AudioAction::Import),
            "record" => e.change_source(&self.ctx, AudioAction::Start),
            "stopRecording" => e.change_source(&self.ctx, AudioAction::Finish),
            "play" => e.toggle(),
            "apply" => e.decide(Decision::Accepted),
            "skip" => e.decide(Decision::Skipped),
            "previous" => e.previous_suggestion(),
            "undo" => e.history(false),
            "redo" => e.history(true),
            "delete" => e.manual(false, false),
            "backspace" => e.manual(true, false),
            "selectAll" => e.select_all(),
            "cut" if e.cursor.selection().is_some() => e.manual(false, true),
            "save" => e.request_save(&self.ctx),
            "export" => e.export(),
            "exportDataset" => e.export_dataset(),
            _ => {}
        }
        if matches!(
            action,
            "apply" | "undo" | "redo" | "delete" | "backspace" | "cut"
        ) {
            e.cursor.align_to_visible_word(&e.words, &e.cuts());
        }
    }

    pub fn finish_save(&mut self) {
        self.editor.finish_save();
    }

    pub fn selection_text(&self) -> String {
        self.editor.selection_text()
    }

    pub fn seek(&mut self, time: f64) {
        self.editor.seek_playhead(time);
    }

    pub fn set_dragging(&mut self, dragging: bool) {
        self.dragging = dragging;
    }

    pub fn place_word(&mut self, index: usize, after: bool, extend: bool, seek: bool) {
        let e = &mut self.editor;
        let Some(word) = e.words.get(index) else {
            return;
        };
        e.token_anchor = Some(word.start);
        e.token_selection = None;
        e.cursor
            .place_with_affinity(index + usize::from(after), extend, after);
        if seek && !extend {
            e.seek(word.start);
        } else {
            e.transport.lock().unwrap().scrub = None;
        }
    }

    pub fn move_caret(&mut self, key: &str, extend: bool, jump: bool, rects: &[f32]) {
        let key = match key {
            "ArrowLeft" => Key::ArrowLeft,
            "ArrowRight" => Key::ArrowRight,
            "ArrowUp" => Key::ArrowUp,
            "ArrowDown" => Key::ArrowDown,
            "Home" => Key::Home,
            "End" => Key::End,
            _ => return,
        };
        let e = &mut self.editor;
        e.word_rects = rects
            .chunks_exact(5)
            .map(|r| {
                (
                    r[0] as usize,
                    egui::Rect::from_min_max(pos2(r[1], r[2]), pos2(r[3], r[4])),
                )
            })
            .collect();
        e.move_caret(key, extend, jump);
    }

    pub fn focus_suggestion(&mut self, index: usize) {
        let e = &mut self.editor;
        if e.session.decisions.get(index) == Some(&Decision::Pending) {
            e.session.focus = Some(index);
            e.token_anchor = None;
            e.token_selection = None;
            e.queue();
        }
    }

    pub fn plan(&mut self, goal: String) {
        if !goal.trim().is_empty() {
            self.editor.prompt = Some(goal);
            self.editor.submit_agent();
        }
    }
}
