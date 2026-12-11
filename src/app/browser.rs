use super::*;
use serde_json::json;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct BrowserEditor {
    editor: Editor,
    preview: Option<Editor>,
    pending_words: Vec<bool>,
    deleted_words: usize,
    source_revision: u32,
    ctx: Context,
    dragging: bool,
}

impl BrowserEditor {
    fn active(&mut self) -> &mut Editor {
        self.preview.as_mut().unwrap_or(&mut self.editor)
    }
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
        let editor = Editor::new(&ctx, Arc::new(audio), words, suggestions, title, true);
        Ok(Self {
            editor,
            preview: None,
            pending_words: Vec::new(),
            deleted_words: 0,
            source_revision: 0,
            ctx,
            dragging: false,
        })
    }

    pub fn snapshot(&mut self) -> String {
        let e = &mut self.editor;
        if !matches!(e.save.state, save::State::Saving(_)) {
            let old_audio = e.audio.clone();
            e.poll_source(&self.ctx);
            if !Arc::ptr_eq(&old_audio, &e.audio) {
                self.preview = None;
                self.pending_words.clear();
                self.deleted_words = 0;
                self.source_revision += 1;
            }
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
                    "decision": match decision {
                        Decision::Pending => "pending",
                        Decision::Accepted => "accepted",
                        Decision::Skipped => "skipped",
                    },
                })
            })
            .collect();
        let source_cuts = e.cuts();
        let edit_words: Vec<_> = e
            .words
            .iter()
            .enumerate()
            .filter(|(_, word)| !transcript::is_removed(word, &source_cuts))
            .map(|(source, word)| {
                json!({
                    "source": source, "text": word.text, "paragraph": word.paragraph,
                    "start": word.start, "end": word.end,
                })
            })
            .collect();
        let p = self.preview.as_ref().unwrap_or(e);
        let cuts = p.cuts();
        let removed: Vec<_> = p
            .words
            .iter()
            .map(|word| transcript::is_removed(word, &cuts))
            .collect();
        let cut_words: Vec<_> = p
            .words
            .iter()
            .map(|word| transcript::is_cut(word, &cuts))
            .collect();
        json!({
            "title": e.title, "duration": p.audio.duration(), "words": p.words,
            "removed": removed, "cutWords": cut_words, "cuts": cuts, "peaks": p.peaks,
            "pendingWords": self.pending_words, "deletedWords": self.deleted_words,
            "sourceKey": e.save_key, "sourceRevision": self.source_revision,
            "editWords": edit_words, "sourceCuts": source_cuts,
            "suggestions": suggestions, "focus": e.session.focus,
            "selection": p.cursor.selection(), "status": e.status,
            "source": source, "sourceMessage": source_message, "sourceError": e.source_error,
            "saveState": save_state, "canSave": e.save.can_save(), "saveError": save_error,
            "playbackAvailable": e.playback_available() && !p.audio.frames.is_empty(), "feedbackError": e.feedback.error,
        })
        .to_string()
    }

    pub fn transport(&mut self) -> String {
        let dragging = self.dragging;
        let e = self.active();
        let playback_word = if dragging {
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
        if matches!(action, "play" | "export" | "selectAll") {
            let e = self.active();
            match action {
                "play" => e.toggle(),
                "export" => e.export(),
                "selectAll" => e.select_all(),
                _ => unreachable!(),
            }
            if action == "export"
                && let Some(preview) = &self.preview
            {
                self.editor.status.clone_from(&preview.status);
            }
            return;
        }
        if matches!(action, "import" | "record") {
            self.pause();
        }
        let e = &mut self.editor;
        match action {
            "import" => e.change_source(&self.ctx, AudioAction::Import),
            "record" => e.change_source(&self.ctx, AudioAction::Start),
            "stopRecording" => e.change_source(&self.ctx, AudioAction::Finish),
            "apply" => e.decide(Decision::Accepted),
            "skip" => e.decide(Decision::Skipped),
            "previous" => e.previous_suggestion(),
            "undo" => e.history(false),
            "redo" => e.history(true),
            "delete" => e.manual(false, false),
            "backspace" => e.manual(true, false),
            "cut" if e.cursor.selection().is_some() => e.manual(false, true),
            "save" => e.request_save(&self.ctx),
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
        self.preview
            .as_ref()
            .unwrap_or(&self.editor)
            .selection_text()
    }

    pub fn seek(&mut self, time: f64) {
        self.active().seek_playhead(time);
    }

    pub fn jump_word(&mut self, index: usize) {
        let e = self.active();
        if let Some(word) = e.words.get(index) {
            e.seek_playhead(word.start);
        }
    }

    pub fn set_dragging(&mut self, dragging: bool) {
        self.dragging = dragging;
    }

    pub fn place_word(&mut self, index: usize, after: bool, extend: bool, seek: bool) {
        let playback_available = self.editor.playback_available();
        let e = self.active();
        let Some(word) = e.words.get(index) else {
            return;
        };
        let span = Cut {
            start: word.start,
            end: word.end,
        };
        e.token_anchor = Some(span.start);
        e.token_selection = None;
        e.cursor
            .place_with_affinity(index + usize::from(after), extend, after);
        if seek && !extend && playback_available && e.ensure_playback() {
            e.transport
                .lock()
                .unwrap()
                .scrub_word(&e.audio, span.start, Some((index, span)));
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
        let e = self.active();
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

    pub fn plan(&mut self, goal: String) {
        if !goal.trim().is_empty() {
            self.editor.prompt = Some(goal);
            self.editor.submit_agent();
        }
    }

    pub fn pause(&mut self) {
        for editor in std::iter::once(&self.editor).chain(self.preview.as_ref()) {
            let mut t = editor.transport.lock().unwrap();
            t.playing = false;
            t.stop = None;
            t.scrub = None;
        }
    }

    pub fn set_transcript(&mut self, parts: Option<String>) -> Result<(), JsValue> {
        let (preview, pending, deleted) = if let Some(parts) = parts {
            let e = &self.editor;
            let parts = serde_json::from_str(&parts)
                .map_err(|error| JsValue::from_str(&error.to_string()))?;
            let arranged = crate::transcript_edit::arrange(&e.audio, &e.words, &e.cuts(), parts)
                .map_err(JsValue::from_str)?;
            let preview = Editor::new(
                &self.ctx,
                Arc::new(arranged.audio),
                arranged.words,
                Vec::new(),
                e.title.clone(),
                false,
            );
            (Some(preview), arranged.pending, arranged.deleted)
        } else {
            (None, Vec::new(), 0)
        };
        self.pause();
        self.preview = preview;
        self.pending_words = pending;
        self.deleted_words = deleted;
        Ok(())
    }
}
