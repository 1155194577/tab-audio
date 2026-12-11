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
        e.refresh_suggestion();
        e.advance_suggestion(Editor::suggestion_time(&self.ctx), &self.ctx);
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
        let waveform_cuts = e.timeline_cuts(false);
        let removed: Vec<_> = e
            .transcript_words
            .iter()
            .map(|word| transcript::is_removed(word, &waveform_cuts))
            .collect();
        let cut_words: Vec<_> = e
            .transcript_words
            .iter()
            .map(|word| transcript::is_cut(word, &waveform_cuts))
            .collect();
        let pending_words: Vec<_> = e
            .transcript_words
            .iter()
            .map(|word| e.pending_span(word).is_some())
            .collect();
        let draft = e.typing.as_ref().map(|typing| {
            json!({ "range": typing.visible, "trailing": typing.trailing, "text": typing.text })
        });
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
                let anchor = e.suggestion_anchor(*s);
                let tail = e.transcript_sources.iter().enumerate()
                    .rposition(|(n, source)| {
                        !removed[n]
                            && source.is_some_and(|i| transcript::is_cut(&e.words[i], &[e.display_cut(s.cut)]))
                    });
                let preview = anchor.map(|anchor| {
                    sentence_range(&e.transcript_words, anchor, tail.unwrap_or(anchor).max(anchor))
                        .filter(|&i| !removed[i])
                        .map(|i| {
                            let source = e.transcript_sources[i].map(|j| &e.words[j]);
                            let cut = e.display_cut(s.cut);
                            json!({"text": e.transcript_words[i].text,
                                "changed": source.is_some_and(|w| transcript::is_cut(w, &[cut])),
                                "removed": source.is_some_and(|w| transcript::is_removed(w, &[cut]))})
                        }).collect::<Vec<_>>()
                });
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
                    "anchor": anchor, "preview": preview,
                    "decision": match decision {
                        Decision::Pending if pending[i] => "pending",
                        Decision::Pending => "suppressed",
                        Decision::Accepted => "accepted",
                        Decision::Skipped => "skipped",
                    },
                })
            })
            .collect();
        json!({
            "title": e.title, "duration": e.timeline_audio().duration(), "words": e.transcript_words,
            "removed": removed, "cutWords": cut_words, "cuts": cuts, "peaks": e.peaks,
            "waveformCuts": waveform_cuts, "pendingWords": pending_words, "draft": draft,
            "canEditTranscript": !e.words.is_empty() || !e.transcript_words.is_empty(),
            "suggestions": suggestions, "focus": e.inline_suggestion(), "queued": e.session.focus,
            "suggestionWaiting": e.suggestion_idle_until.is_some(),
            "snoozed": e.suggestion_snoozed_until.is_some(), "collapsed": e.suggestion_collapsed,
            "feedbackOpen": e.suggestion_feedback.is_some(),
            "selection": e.cursor.selection(),
            "source": source, "sourceMessage": source_message, "sourceError": e.source_error,
            "saveState": save_state, "canSave": e.save.can_save(), "saveError": save_error,
            "playbackAvailable": e.playback_available(), "feedbackError": e.feedback.error,
        })
        .to_string()
    }

    pub fn transport(&mut self) -> String {
        let e = &mut self.editor;
        let playback_word = if self.dragging || e.typing.is_some() {
            e.playback_target()
                .and_then(|word| (!word.after).then_some(word.index))
        } else {
            e.follow_playback()
        };
        let speech_word = e.poll_speech(&self.ctx);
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
        let e = &mut self.editor;
        match action {
            "import" => e.change_source(&self.ctx, AudioAction::Import),
            "record" => e.change_source(&self.ctx, AudioAction::Start),
            "stopRecording" => e.change_source(&self.ctx, AudioAction::Finish),
            "play" => e.toggle(),
            "apply" if e.inline_suggestion().is_some() => {
                e.decide_suggestion(Decision::Accepted, &self.ctx)
            }
            "skip" => e.suggestion_action(SuggestionAction::Reject, &self.ctx),
            "collapse" => e.suggestion_action(SuggestionAction::ToggleCollapsed, &self.ctx),
            "resume" => e.suggestion_action(SuggestionAction::Resume, &self.ctx),
            "feedback" => e.suggestion_action(SuggestionAction::Feedback, &self.ctx),
            "cancelFeedback" => e.suggestion_feedback = None,
            "snooze" => e.suggestion_action(SuggestionAction::Snooze, &self.ctx),
            "applyTyping" => {
                if e.decide_typing(Decision::Accepted) {
                    e.delay_suggestion(&self.ctx);
                }
            }
            "skipTyping" => {
                e.decide_typing(Decision::Skipped);
            }
            "previous" => e.previous_suggestion(),
            "undo" => e.history(false),
            "redo" if e.typing.is_none() => e.history(true),
            "delete" => e.manual(false, false, &self.ctx),
            "backspace" => e.manual(true, false, &self.ctx),
            "selectAll" => e.select_all(),
            "cut" if e.cursor.selection().is_some() => e.manual(false, true, &self.ctx),
            "save" => e.request_save(&self.ctx),
            "export" => e.export(),
            "exportDataset" => e.export_dataset(),
            _ => {}
        }
        if matches!(action, "apply" | "applyTyping" | "undo" | "redo") {
            e.cursor
                .align_to_visible_word(&e.transcript_words, &e.timeline_cuts(false));
        }
        if matches!(
            action,
            "applyTyping" | "skipTyping" | "undo" | "redo" | "delete" | "backspace" | "cut"
        ) {
            e.watch_caret_suggestion(&self.ctx);
        }
    }

    pub fn type_text(&mut self, text: String) {
        let e = &mut self.editor;
        if let Some(draft) = &mut e.typing {
            draft.text = text;
        } else {
            e.cursor
                .align_to_visible_word(&e.transcript_words, &e.timeline_cuts(false));
            e.begin_typing(text);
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
        self.editor.watch_suggestion(None, false, &self.ctx);
    }

    pub fn set_dragging(&mut self, dragging: bool) {
        self.dragging = dragging;
        self.editor.drag_selecting = dragging;
    }

    pub fn hover_suggestion(&mut self, index: Option<usize>) {
        let e = &mut self.editor;
        let spot = index.filter(|&i| i < e.transcript_words.len() && e.typing.is_none());
        e.watch_suggestion(spot, false, &self.ctx);
    }

    pub fn place_word(&mut self, index: usize, after: bool, extend: bool, preview: bool) {
        let e = &mut self.editor;
        if index >= e.transcript_words.len() {
            return;
        }
        e.token_anchor = e.transcript_sources[index].map(|source| e.words[source].start);
        e.token_selection = None;
        e.cursor
            .place_with_affinity(index + usize::from(after), extend, after);
        if extend {
            e.watch_suggestion(None, false, &self.ctx);
        } else {
            e.watch_caret_suggestion(&self.ctx);
        }
        if preview && !extend {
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
        e.watch_caret_suggestion(&self.ctx);
    }

    pub fn focus_suggestion(&mut self, index: usize) {
        let e = &mut self.editor;
        if e.pending_reviews.contains(&index) {
            e.session.focus = Some(index);
            if let Some(anchor) = e.suggestion_anchor(e.suggestions[index]) {
                e.cursor.place(anchor, false);
            }
            e.token_anchor = None;
            e.token_selection = None;
            e.transport.lock().unwrap().playing = false;
        }
    }

    pub fn completion(&self, text: &str) -> Option<String> {
        predict_suffix(&self.editor.words, text)
    }

    pub fn save_feedback(&mut self, note: String) -> Option<String> {
        let e = &mut self.editor;
        let draft = e.suggestion_feedback.as_ref()?;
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

    pub fn rewrite(&mut self, start: usize, end: usize, goal: Option<String>) -> Option<String> {
        let e = &mut self.editor;
        let Some((scope, selected)) = e.agent_scope(Some(start..end)) else {
            return Some("Select at least one original transcript word for the agent.".into());
        };
        let local_only = goal.is_none();
        let mut request = e.agent_request(
            goal.unwrap_or_else(|| "remove fillers, pauses, retakes, and breaths".into()),
            scope,
            selected,
        );
        if local_only {
            request.suggestions = e
                .session
                .pending_from(0)
                .map(|i| e.suggestions[i])
                .collect();
        }
        e.run_agent(&self.ctx, request, local_only);
        None
    }

    pub fn plan(&mut self, goal: String) -> Option<String> {
        if !goal.trim().is_empty() {
            self.editor.prompt = Some(goal);
            self.editor.submit_agent(&self.ctx);
        }
        self.editor.prompt_error.map(str::to_owned)
    }
}
