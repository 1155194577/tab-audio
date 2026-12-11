use super::*;
use serde_json::json;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct BrowserEditor {
    editor: Editor,
    preview: Option<Editor>,
    preview_sources: Vec<Option<usize>>,
    pending_words: Vec<bool>,
    deleted_words: usize,
    preview_cut_count: usize,
    source_revision: u32,
    ctx: Context,
    dragging: bool,
}

impl BrowserEditor {
    fn alignment_target(&self, revision: u32) -> Result<&Editor, String> {
        let editor = &self.editor;
        if revision != self.source_revision
            || !matches!(editor.source_input, AudioInput::Idle)
            || !editor.words.is_empty()
            || !editor.transcript_words.is_empty()
        {
            return Err("This recording is no longer ready for transcript alignment.".into());
        }
        if editor.audio.duration() > 600.0 {
            return Err("Transcript alignment supports recordings up to 10 minutes.".into());
        }
        Ok(editor)
    }
}

impl BrowserEditor {
    fn active(&mut self) -> &mut Editor {
        self.preview.as_mut().unwrap_or(&mut self.editor)
    }

    fn plan_request(&self, goal: String) -> Result<agent::Request, String> {
        let (scope, selection) = if let Some(preview) = &self.preview {
            if let Some(selection) = preview.cursor.selection() {
                (
                    crate::transcript_edit::selected_source_scope(&self.preview_sources, selection)
                        .map_err(str::to_owned)?,
                    true,
                )
            } else {
                (0..self.editor.words.len(), false)
            }
        } else {
            self.editor
                .agent_scope(self.editor.cursor.selection())
                .ok_or("Select at least one original transcript word for the agent.")?
        };
        Ok(self.editor.agent_request(goal, scope, selection))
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
            preview_sources: Vec::new(),
            pending_words: Vec::new(),
            deleted_words: 0,
            preview_cut_count: 0,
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
                self.preview_sources.clear();
                self.pending_words.clear();
                self.deleted_words = 0;
                self.preview_cut_count = 0;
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
        let mut pending = vec![false; e.suggestions.len()];
        for &index in &e.pending_reviews {
            pending[index] = true;
        }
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
                    "timelineCuts": e.timeline.as_ref().map_or_else(
                        || vec![e.display_cut(s.cut)],
                        |timeline| timeline.cuts(&e.audio, &[s.cut], false),
                    ),
                    "reason": reason,
                    "warning": agent.and_then(|edit| edit.warning),
                    "decision": match decision {
                        Decision::Pending if pending[i] => "pending",
                        Decision::Pending => "suppressed",
                        Decision::Accepted => "accepted",
                        Decision::Skipped => "skipped",
                    },
                })
            })
            .collect();
        let source_cuts = e.timeline_cuts(false);
        let edit_words: Vec<_> = e
            .transcript_words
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
        let cuts = p.timeline_cuts(false);
        let cut_count = self
            .preview
            .as_ref()
            .map_or(cuts.len(), |_| self.preview_cut_count);
        let removed: Vec<_> = p
            .transcript_words
            .iter()
            .map(|word| transcript::is_removed(word, &cuts))
            .collect();
        let cut_words: Vec<_> = p
            .transcript_words
            .iter()
            .map(|word| transcript::is_cut(word, &cuts))
            .collect();
        let pending_words = self.preview.as_ref().map_or_else(
            || {
                p.transcript_words
                    .iter()
                    .map(|word| p.pending_span(word).is_some())
                    .collect()
            },
            |_| self.pending_words.clone(),
        );
        json!({
            "title": e.title, "duration": p.timeline_audio().duration(), "words": p.transcript_words,
            "removed": removed, "cutWords": cut_words, "cuts": cuts, "cutCount": cut_count, "peaks": p.peaks,
            "pendingWords": pending_words, "deletedWords": self.deleted_words, "arrangedPreview": self.preview.is_some(),
            "sourceKey": e.save_key, "sourceRevision": self.source_revision,
            "editWords": edit_words, "sourceCuts": source_cuts,
            "hasTranscript": !e.words.is_empty() || !e.transcript_words.is_empty(),
            "suggestions": suggestions, "focus": e.session.focus,
            "selection": p.cursor.selection(), "status": e.status,
            "source": source, "sourceMessage": source_message, "sourceError": e.source_error,
            "saveState": save_state, "canSave": e.save.can_save(), "saveError": save_error,
            "playbackAvailable": e.playback_available() && !p.timeline_audio().frames.is_empty(), "feedbackError": e.feedback.error,
        })
        .to_string()
    }

    pub fn transport(&mut self) -> String {
        let dragging = self.dragging;
        let ctx = self.ctx.clone();
        let e = self.active();
        let playback_word = if dragging {
            e.playback_target()
                .and_then(|word| (!word.after).then_some(word.index))
        } else {
            e.follow_playback()
        };
        let speech_word = e.poll_speech(&ctx);
        let caret = e.cursor.target(e.transcript_words.len()).map(|word| {
            json!({
                "index": word.index, "after": word.after,
            })
        });
        let t = e.transport.lock().unwrap();
        let position = t.scrub.as_ref().map_or(t.position, |scrub| scrub.position);
        let preview_word = t.scrub.as_ref().map(|scrub| scrub.word);
        let auditioning = t.stop.is_some();
        json!({
            "position": e.timeline_audio().time(position as usize),
            "playing": t.playing,
            "auditioning": auditioning,
            "previewWord": preview_word,
            "playingWord": speech_word.or(preview_word).or(playback_word.filter(|_| t.playing && !auditioning)),
            "caret": caret,
            "status": e.status,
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
            "undo" => e.history(false),
            "redo" if e.typing.is_none() => e.history(true),
            "redo" => return,
            "save" => e.request_save(&self.ctx),
            "exportDataset" => e.export_dataset(),
            _ => {}
        }
        if matches!(action, "undo" | "redo") {
            e.cursor
                .align_to_visible_word(&e.transcript_words, &e.timeline_cuts(false));
        }
    }

    pub fn alignment_audio(&self, revision: u32) -> Result<Vec<f32>, String> {
        const MODEL_RATE: u64 = 16_000;
        let audio = &self.alignment_target(revision)?.audio;
        let rate = u64::from(audio.rate);
        let len = audio.frames.len() as u64 * MODEL_RATE / rate;
        let mut start = 0;
        Ok((1..=len)
            .map(|i| {
                let end = (i * rate / MODEL_RATE) as usize;
                let next = end.max(start + 1);
                let mean = audio.frames[start..next]
                    .iter()
                    .map(|f| (f[0] + f[1]) * 0.5)
                    .sum::<f32>()
                    / (next - start) as f32;
                start = end;
                mean
            })
            .collect())
    }

    pub fn apply_alignment(&mut self, revision: u32, json: &str) -> Result<(), String> {
        let duration = self.alignment_target(revision)?.audio.duration();
        let words: Vec<Word> = serde_json::from_str(json).map_err(|error| error.to_string())?;
        if words.is_empty() {
            return Err("Enter the transcript before aligning.".into());
        }
        crate::edit::validate(&words, duration)?;
        let e = &mut self.editor;
        e.aligned = true;
        e.save_key = save::browser_key(&e.audio);
        e.words = words;
        e.rebuild_timeline(e.timeline.clone());
        e.cursor.place(0, false);
        e.edits_changed();
        Ok(())
    }

    pub fn finish_save(&mut self) {
        self.editor.finish_save();
    }

    pub fn review_suggestion(&mut self, index: usize, accept: bool) -> bool {
        let e = &mut self.editor;
        e.refresh_reviews();
        e.advance_suggestion(Editor::suggestion_time(&self.ctx), &self.ctx);
        if !matches!(e.source_input, AudioInput::Idle)
            || !e.pending_reviews.contains(&index)
            || e.suggestion_after.is_some()
        {
            return false;
        }
        e.session.focus = Some(index);
        let decision = if accept {
            Decision::Accepted
        } else {
            Decision::Skipped
        };
        e.decide_suggestion(decision, &self.ctx);
        if e.session.decisions[index] != decision {
            return false;
        }
        if accept {
            e.cursor
                .align_to_visible_word(&e.transcript_words, &e.timeline_cuts(false));
            self.pause();
        }
        true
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
        if let Some(word) = e.transcript_words.get(index) {
            e.seek_playhead(word.start);
        }
    }

    pub fn set_dragging(&mut self, dragging: bool) {
        self.dragging = dragging;
        self.active().drag_selecting = dragging;
    }

    pub fn place_word(&mut self, index: usize, after: bool, extend: bool, preview: bool) {
        let playback_available = self.editor.playback_available();
        let e = self.active();
        if index >= e.transcript_words.len() {
            return;
        }
        e.token_anchor = e.transcript_sources[index].map(|source| e.words[source].start);
        e.token_selection = None;
        e.cursor
            .place_with_affinity(index + usize::from(after), extend, after);
        if preview && !extend && playback_available {
            e.preview_clicked_word(index);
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

    pub fn plan_input(&self, goal: String) -> Result<String, JsValue> {
        let request = self
            .plan_request(goal)
            .map_err(|error| JsValue::from_str(&error))?;
        let preview_ids = self.preview.as_ref().map(|_| {
            self.preview_sources
                .iter()
                .flatten()
                .copied()
                .collect::<std::collections::BTreeSet<_>>()
        });
        let words: Vec<_> = request
            .visible_words()
            .filter(|(id, _)| preview_ids.as_ref().is_none_or(|ids| ids.contains(id)))
            .map(|(id, word)| json!({ "id": id, "text": word.text, "start": word.start, "end": word.end }))
            .collect();
        Ok(json!({ "goal": request.goal, "words": words, "source_revision": self.source_revision }).to_string())
    }

    pub fn plan(&mut self, goal: String, proposals: Option<String>) -> Option<String> {
        if goal.trim().is_empty() {
            return None;
        }
        let request = match self.plan_request(goal) {
            Ok(request) => request,
            Err(error) => return Some(error),
        };
        if let Some(proposals) = proposals
            && let Ok(review) = agent::review_proposals(&request, &proposals)
        {
            self.editor.apply_review(Ok(review));
        } else {
            self.editor.run_agent(&self.ctx, request, false);
        }
        None
    }

    pub fn completion(&self, text: &str) -> Option<String> {
        predict_suffix(&self.editor.words, text)
    }

    pub fn rewrite(&mut self, indexes: Vec<u32>, goal: Option<String>) -> Option<String> {
        let e = &mut self.editor;
        let sources: Vec<_> = indexes
            .iter()
            .map(|&i| e.transcript_sources.get(i as usize).copied().flatten())
            .collect();
        let scope = match crate::transcript_edit::selected_source_scope(&sources, 0..sources.len())
        {
            Ok(scope) => scope,
            Err(error) => return Some(error.into()),
        };
        let local_only = goal.is_none();
        let mut request = e.agent_request(
            goal.unwrap_or_else(|| "remove fillers, pauses, retakes, and breaths".into()),
            scope,
            true,
        );
        if local_only {
            request.suggestions = e
                .session
                .pending_from(0)
                .map(|i| e.suggestions[i])
                .collect();
        }
        match agent::run(request, local_only) {
            Ok(review) => {
                e.apply_review(Ok(review));
                None
            }
            Err(error) => Some(error.to_string()),
        }
    }

    pub fn open_feedback(&mut self, index: usize) -> bool {
        let e = &mut self.editor;
        if e.pending_reviews.contains(&index)
            && let Some((proposal_id, edit)) = e.suggestion_feedback_edit(index)
        {
            e.suggestion_feedback = Some(SuggestionFeedback {
                proposal_id,
                edit,
                note: String::new(),
                error: None,
            });
            return true;
        }
        false
    }

    pub fn save_feedback(&mut self, note: String) -> Option<String> {
        let e = &mut self.editor;
        let Some(draft) = &e.suggestion_feedback else {
            return Some("This suggestion is no longer available.".into());
        };
        match e.feedback.note(
            draft.proposal_id,
            draft.edit.clone(),
            note.trim().to_owned(),
        ) {
            Ok(()) => {
                e.suggestion_feedback = None;
                e.status = "Suggestion feedback recorded".into();
                None
            }
            Err(error) => Some(error),
        }
    }

    pub fn cancel_feedback(&mut self) {
        self.editor.suggestion_feedback = None;
    }

    pub fn pause(&mut self) {
        for editor in std::iter::once(&self.editor).chain(self.preview.as_ref()) {
            let mut t = editor.transport.lock().unwrap();
            t.playing = false;
            t.stop = None;
            t.scrub = None;
            t.speech = None;
        }
        for editor in std::iter::once(&mut self.editor).chain(self.preview.as_mut()) {
            if editor.speech.take().is_some() {
                crate::web::cancel_speech();
            }
        }
    }

    pub fn set_transcript(&mut self, parts: Option<String>) -> Result<(), JsValue> {
        let (preview, sources, pending, deleted, cut_count) = if let Some(parts) = parts {
            let e = &self.editor;
            let parts = serde_json::from_str(&parts)
                .map_err(|error| JsValue::from_str(&error.to_string()))?;
            let pending: Vec<_> = e
                .transcript_words
                .iter()
                .map(|word| e.pending_span(word).is_some())
                .collect();
            let arranged = crate::transcript_edit::arrange(
                e.timeline_audio(),
                &e.transcript_words,
                &e.timeline_cuts(false),
                &pending,
                parts,
            )
            .map_err(JsValue::from_str)?;
            let sources = arranged
                .sources
                .iter()
                .map(|source| source.and_then(|index| e.transcript_sources[index]))
                .collect();
            let preview = Editor::new(
                &self.ctx,
                Arc::new(arranged.audio),
                arranged.words,
                Vec::new(),
                e.title.clone(),
                false,
            );
            (
                Some(preview),
                sources,
                arranged.pending,
                arranged.deleted,
                arranged.cut_count,
            )
        } else {
            (None, Vec::new(), Vec::new(), 0, 0)
        };
        self.pause();
        self.preview = preview;
        self.preview_sources = sources;
        self.pending_words = pending;
        self.deleted_words = deleted;
        self.preview_cut_count = cut_count;
        Ok(())
    }
}
