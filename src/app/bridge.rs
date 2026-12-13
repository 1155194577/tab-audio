use super::*;
use serde_json::json;

#[cfg(target_arch = "wasm32")]
#[derive(serde::Deserialize)]
struct PlannerScope {
    visible: Vec<usize>,
    selected: Option<Vec<usize>>,
}

pub struct UiEditor {
    editor: Editor,
    preview: Option<Editor>,
    preview_cut_count: usize,
    source_revision: u32,
    ctx: Context,
}

fn score_join(audio: &Audio, cut: Cut) -> Option<(Plan, [Cut; 2])> {
    let plan = Plan::build(audio, &[cut], &[]);
    let ranges = plan.join_context(audio, audio.at(cut.start))?;
    if ranges.iter().any(std::ops::Range::is_empty) {
        return None;
    }
    let context = ranges.map(|range| Cut {
        start: audio.time(range.start),
        end: audio.time(range.end),
    });
    Some((plan, context))
}

impl UiEditor {
    pub fn new() -> Result<Self, String> {
        let (audio, words, title) = crate::demo().map_err(|error| error.to_string())?;
        Self::from_parts(
            audio,
            words,
            title,
            true,
            #[cfg(all(not(target_arch = "wasm32"), feature = "whisper"))]
            std::env::var_os("WHISPER_MODEL").map(std::path::PathBuf::from),
        )
    }

    pub fn from_parts(
        audio: Audio,
        words: Vec<Word>,
        title: String,
        bundled: bool,
        #[cfg(all(not(target_arch = "wasm32"), feature = "whisper"))] whisper_model: Option<
            std::path::PathBuf,
        >,
    ) -> Result<Self, String> {
        crate::edit::validate(&words, audio.duration()).map_err(|e| e.to_string())?;
        #[cfg(not(target_arch = "wasm32"))]
        let speech = crate::detect_speech(&audio).map_err(|e| e.to_string())?;
        let suggestions = crate::edit::suggestions(&words, |gap| {
            audio.breath_in(gap, |gap| {
                #[cfg(not(target_arch = "wasm32"))]
                if let Some(regions) = &speech {
                    let interior = Cut {
                        start: gap.start + 0.05,
                        end: gap.end - 0.05,
                    };
                    return regions.iter().any(|r| r.overlaps(interior));
                }
                audio.energy_speech(gap)
            })
        });
        let ctx = Context::default();
        #[cfg_attr(target_arch = "wasm32", allow(unused_mut))]
        let mut editor = Editor::new(
            &ctx,
            Arc::new(audio),
            words,
            suggestions,
            title,
            bundled,
            #[cfg(all(not(target_arch = "wasm32"), feature = "whisper"))]
            whisper_model,
        );
        #[cfg(not(target_arch = "wasm32"))]
        {
            editor.wall_clock = Some(std::time::Instant::now());
        }
        Ok(Self {
            editor,
            preview: None,
            preview_cut_count: 0,
            source_revision: 0,
            ctx,
        })
    }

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

    fn active(&mut self) -> &mut Editor {
        self.preview.as_mut().unwrap_or(&mut self.editor)
    }

    #[cfg(target_arch = "wasm32")]
    pub fn recording_feedback(&self) -> wasm_bindgen::JsValue {
        match &self.editor.source_input {
            AudioInput::Recording(recorder) => recorder.feedback(),
            _ => wasm_bindgen::JsValue::NULL,
        }
    }

    pub fn snapshot(&mut self) -> String {
        let e = &mut self.editor;
        if !matches!(e.save.state, save::State::Saving(_)) {
            let old_audio = e.audio.clone();
            e.poll_source(&self.ctx);
            if !Arc::ptr_eq(&old_audio, &e.audio) {
                #[cfg(not(target_arch = "wasm32"))]
                {
                    e.wall_clock = Some(std::time::Instant::now());
                }
                self.preview = None;
                self.preview_cut_count = 0;
                self.source_revision += 1;
            }
        }
        #[cfg(not(target_arch = "wasm32"))]
        {
            if let Some(joins) = e.prepared.try_iter().last() {
                e.cache = joins;
            }
            e.poll_codec();
            e.poll_agent();
            if let Some(preview) = &mut self.preview {
                if let Some(joins) = preview.prepared.try_iter().last() {
                    preview.cache = joins;
                }
                preview.poll_codec();
            }
        }
        #[cfg(all(not(target_arch = "wasm32"), feature = "fish"))]
        if let Some(result) = e.fish.as_ref().and_then(|job| job.try_recv().ok()) {
            e.status = match result {
                Ok(()) => "Exported Fish infill to tab-audio-infill.wav".to_owned(),
                Err(error) => format!("Fish infill failed: {error}"),
            };
            e.fish = None;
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
            .session
            .decisions
            .iter()
            .enumerate()
            .map(|(i, decision)| {
                let s = e.review_suggestion(i);
                let agent = e.agent_edits.get(&i).map(|review| &review.edit);
                let reason =
                    agent.map_or_else(|| s.kind.description(), |edit| edit.reason.as_str());
                let removed_take = s
                    .takes
                    .and_then(|takes| {
                        takes
                            .iter()
                            .position(|take| s.cut.start <= take.start && s.cut.end >= take.end)
                    })
                    .map(|index| index + 1);
                json!({
                    "kind": if agent.is_some() { Kind::Agent } else { s.kind },
                    "label": if agent.is_some() { Kind::Agent.label() } else { s.kind.label() },
                    "cut": e.display_cut(s.cut),
                    "takes": s.takes,
                    "removedTake": removed_take,
                    "joinContext": score_join(&e.audio, s.cut).map(|(_, context)| context),
                    "timelineCuts": e.timeline.as_ref().map_or_else(
                        || vec![e.display_cut(s.cut)],
                        |timeline| timeline.cuts(&e.audio, &[s.cut], false),
                    ),
                    "reason": reason,
                    "proposalId": e.agent_edits.get(&i).map(|review| review.proposal_id),
                    "warning": agent.and_then(|edit| edit.warning),
                    "decision": match decision {
                        Decision::Pending if pending[i] => "pending",
                        Decision::Pending => "suppressed",
                        Decision::Accepted | Decision::AcceptedDraft => "accepted",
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
        #[cfg(not(target_arch = "wasm32"))]
        let codecs = [Codec::Crossfade, Codec::Mimi, Codec::SpeechTokenizer]
            .into_iter()
            .map(|codec| {
                json!({
                    "id": codec,
                    "label": codec.to_string(),
                    "available": codec.available(),
                })
            })
            .collect::<Vec<_>>();
        #[cfg(target_arch = "wasm32")]
        let codecs = vec![json!({
            "id": Codec::Crossfade,
            "label": Codec::Crossfade.to_string(),
            "available": true,
        })];
        #[cfg(not(target_arch = "wasm32"))]
        let agent_busy = e.agent_job.is_some();
        #[cfg(target_arch = "wasm32")]
        let agent_busy = false;
        json!({
            "platform": if cfg!(target_arch = "wasm32") { "web" } else { "desktop" },
            "title": e.title, "duration": p.timeline_audio().duration(), "words": p.transcript_words,
            "removed": removed, "cuts": cuts, "cutCount": cut_count, "peaks": p.peaks,
            "arrangedPreview": self.preview.is_some(),
            "sourceKey": e.save_key, "sourceRevision": self.source_revision,
            "editWords": edit_words, "sourceCuts": source_cuts,
            "hasTranscript": !e.words.is_empty() || !e.transcript_words.is_empty(),
            "suggestions": suggestions, "focus": e.session.focus,
            "status": e.status,
            "source": source, "sourceMessage": source_message, "sourceError": e.source_error,
            "saveState": save_state, "canSave": e.save.can_save(), "saveError": save_error,
            "playbackAvailable": e.playback_available() && !p.timeline_audio().frames.is_empty() && p.can_preview(),
            "feedbackError": e.feedback.error,
            "codec": e.codec,
            "effectiveCodec": e.effective_codec(),
            "codecBusy": e.codec_busy || p.codec_busy,
            "canPreview": e.can_preview() && p.can_preview(),
            "agentBusy": agent_busy,
            "codecs": codecs,
        })
        .to_string()
    }

    pub fn transport(&mut self) -> String {
        #[cfg(target_arch = "wasm32")]
        let ctx = self.ctx.clone();
        let e = self.active();
        let playback_word = e.follow_playback();
        #[cfg(target_arch = "wasm32")]
        let speech_word = e.poll_speech(&ctx);
        #[cfg(not(target_arch = "wasm32"))]
        let speech_word: Option<usize> = None;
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
        if matches!(action, "play" | "export") {
            let e = self.active();
            match action {
                "play" => e.toggle(),
                "export" => e.export(),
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
            #[cfg(target_arch = "wasm32")]
            "cancelRecording"
                if matches!(
                    e.source_input,
                    AudioInput::Recording(_) | AudioInput::Pending(_, AudioAction::Start)
                ) =>
            {
                e.source_input = AudioInput::Idle;
            }
            "undo" => e.history(false),
            "redo" if e.typing.is_none() => e.history(true),
            "redo" => return,
            "save" => e.request_save(&self.ctx),
            #[cfg(target_arch = "wasm32")]
            "exportDataset" => e.export_dataset(),
            #[cfg(not(target_arch = "wasm32"))]
            "exportDataset" => {
                e.status = format!(
                    "Edit dataset is saved locally at {}",
                    e.feedback.path().display()
                );
            }
            _ => {}
        }
        if matches!(action, "undo" | "redo") {
            e.cursor
                .align_to_visible_word(&e.transcript_words, &e.timeline_cuts(false));
        }
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub fn default_export_name(&self) -> &'static str {
        match self.editor.codec {
            Codec::Crossfade => "tab-audio-edited.wav",
            Codec::Mimi => "tab-audio-mimi.wav",
            Codec::SpeechTokenizer => "tab-audio-speechtokenizer.wav",
        }
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub fn export_to(&mut self, path: &std::path::Path) {
        self.active().export_to(path);
        if let Some(preview) = &self.preview {
            self.editor.status.clone_from(&preview.status);
        }
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub fn export_dataset_to(&mut self, path: &std::path::Path) {
        let source = self.editor.feedback.path();
        let same_file = source.exists()
            && path.exists()
            && std::fs::canonicalize(source)
                .ok()
                .zip(std::fs::canonicalize(path).ok())
                .is_some_and(|(a, b)| a == b);
        let result = if same_file {
            Ok(())
        } else if source.exists() {
            std::fs::copy(source, path).map(|_| ())
        } else {
            std::fs::write(path, b"")
        };
        self.editor.status = match result {
            Ok(()) => format!("Exported edit dataset to {}", path.display()),
            Err(error) => format!("Dataset export failed: {error}"),
        };
    }

    pub fn set_codec(&mut self, name: &str) -> Result<(), String> {
        let codec = match name {
            "crossfade" => Codec::Crossfade,
            #[cfg(not(target_arch = "wasm32"))]
            "mimi" => Codec::Mimi,
            #[cfg(not(target_arch = "wasm32"))]
            "speechtokenizer" => Codec::SpeechTokenizer,
            other => return Err(format!("Unsupported preview engine: {other}")),
        };
        #[cfg(not(target_arch = "wasm32"))]
        {
            if codec != self.editor.codec {
                self.pause();
                self.editor.choose_codec(codec);
            }
            if let Some(preview) = &mut self.preview
                && codec != preview.codec
            {
                preview.choose_codec(codec);
            }
        }
        #[cfg(target_arch = "wasm32")]
        let _ = codec;
        Ok(())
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

    pub fn score_audio(
        &self,
        revision: u32,
        index: usize,
        clip: usize,
    ) -> Result<Vec<f32>, String> {
        let editor = &self.editor;
        if revision != self.source_revision || !matches!(editor.source_input, AudioInput::Idle) {
            return Err("This recording changed before scoring.".into());
        }
        if index >= editor.suggestions.len() {
            return Err("Suggestion no longer exists.".into());
        }
        let suggestion = editor.review_suggestion(index);
        let audio = &editor.audio;
        let excerpt = if clip == 2 {
            let (plan, _) = score_join(audio, suggestion.cut).ok_or("This cut has no join.")?;
            plan.join_excerpt(audio, audio.at(suggestion.cut.start))
                .ok_or("This cut has no join.")?
                .0
        } else {
            let take = suggestion
                .takes
                .and_then(|takes| takes.get(clip).copied())
                .ok_or("This suggestion has no matching take.")?;
            if take.duration() > 30.0 {
                return Err("Jev only scores clips up to 30 seconds.".into());
            }
            Audio {
                frames: audio.frames[audio.at(take.start)..audio.at(take.end)].to_vec(),
                rate: audio.rate,
                channels: audio.channels,
            }
        };
        let samples = excerpt.mono_at(16_000);
        if !(201..=480_000).contains(&samples.len()) {
            return Err("Jev needs at least 201 samples and at most 30 seconds per clip.".into());
        }
        Ok(samples)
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
        debug_assert!(e.suggestions.is_empty());
        e.suggestions
            .extend(crate::edit::retake_suggestions(&e.words));
        e.session
            .decisions
            .resize(e.suggestions.len(), Decision::Pending);
        e.rebuild_timeline(e.timeline.clone());
        e.register_detector_proposals();
        e.refresh_reviews();
        e.session.focus = e.pending_reviews.first().copied();
        e.queue();
        e.cursor.place(0, false);
        e.edits_changed();
        Ok(())
    }

    pub fn finish_save(&mut self) {
        self.editor.finish_save();
    }

    pub fn review_suggestion(&mut self, index: usize, accept: bool) -> bool {
        self.review_suggestion_in_scope(index, accept, false)
    }

    pub(super) fn review_suggestion_in_scope(
        &mut self,
        index: usize,
        accept: bool,
        draft_only: bool,
    ) -> bool {
        let e = &mut self.editor;
        e.refresh_reviews();
        e.advance_suggestion(e.suggestion_time(&self.ctx), &self.ctx);
        if !matches!(e.source_input, AudioInput::Idle)
            || !e.pending_reviews.contains(&index)
            || e.suggestion_after.is_some()
        {
            return false;
        }
        e.session.focus = Some(index);
        let decision = if accept && draft_only {
            Decision::AcceptedDraft
        } else if accept {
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
            #[cfg(target_arch = "wasm32")]
            self.pause();
            #[cfg(not(target_arch = "wasm32"))]
            if let Some(preview) = &self.preview {
                let mut t = preview.transport.lock().unwrap();
                t.playing = false;
                t.stop = None;
                t.scrub = None;
            }
        }
        true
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

    #[cfg(not(target_arch = "wasm32"))]
    pub fn plan(&mut self, goal: String) -> Option<String> {
        if !goal.trim().is_empty() {
            self.editor.prompt = Some(goal);
            self.editor.submit_agent(&self.ctx);
        }
        self.editor.prompt_error.map(str::to_owned)
    }

    #[cfg(target_arch = "wasm32")]
    fn plan_request(&self, goal: String, scope: Option<&str>) -> Result<agent::Request, String> {
        let e = &self.editor;
        let mut request = e.agent_request(goal, 0..e.words.len(), false);
        if let Some(scope) = scope {
            let scope: PlannerScope = serde_json::from_str(scope)
                .map_err(|_| "Could not read the transcript selection.")?;
            let original_ids = |indexes: Vec<usize>| {
                indexes
                    .into_iter()
                    .filter_map(|index| e.transcript_sources.get(index).copied().flatten())
                    .collect::<std::collections::BTreeSet<_>>()
            };
            request.editor_words = Some(original_ids(scope.visible));
            if let Some(selected) = scope.selected {
                request.select_words(&original_ids(selected))?;
            }
        }
        Ok(request)
    }

    #[cfg(target_arch = "wasm32")]
    pub(super) fn plan_input(&self, goal: String, scope: Option<&str>) -> Result<String, String> {
        let request = self.plan_request(goal, scope)?;
        let words: Vec<_> = request
            .visible_words()
            .map(|(id, word)| json!({ "id": id, "text": word.text, "start": word.start, "end": word.end }))
            .collect();
        Ok(json!({ "goal": request.goal, "words": words, "source_revision": self.source_revision }).to_string())
    }

    #[cfg(target_arch = "wasm32")]
    pub(super) fn plan_in_scope(
        &mut self,
        goal: String,
        proposals: Option<&str>,
        scope: Option<&str>,
    ) -> Result<Vec<u32>, String> {
        if goal.trim().is_empty() {
            return Ok(Vec::new());
        }
        let request = self.plan_request(goal, scope)?;
        let review = proposals
            .and_then(|proposals| agent::review_proposals(&request, proposals).ok())
            .map_or_else(|| agent::run(request, false), Ok)
            .map_err(|error| error.to_string())?;
        Ok(self
            .editor
            .apply_review(Ok(review))
            .into_iter()
            .map(|index| index as u32)
            .collect())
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
        #[cfg(not(target_arch = "wasm32"))]
        if !local_only {
            e.run_agent(&self.ctx, request, false);
            return None;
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
            #[cfg(target_arch = "wasm32")]
            {
                t.speech = None;
            }
        }
        #[cfg(target_arch = "wasm32")]
        for editor in std::iter::once(&mut self.editor).chain(self.preview.as_mut()) {
            if editor.speech.take().is_some() {
                crate::web::cancel_speech();
            }
        }
    }

    pub fn set_transcript(&mut self, parts: Option<String>) -> Result<(), String> {
        let (preview, cut_count) = if let Some(parts) = parts {
            let e = &self.editor;
            let parts = serde_json::from_str(&parts).map_err(|error| error.to_string())?;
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
            .map_err(|e| e.to_string())?;
            #[cfg_attr(target_arch = "wasm32", allow(unused_mut))]
            let mut preview = Editor::new(
                &self.ctx,
                Arc::new(arranged.audio),
                arranged.words,
                Vec::new(),
                e.title.clone(),
                false,
                #[cfg(all(not(target_arch = "wasm32"), feature = "whisper"))]
                None,
            );
            #[cfg(not(target_arch = "wasm32"))]
            if e.codec != Codec::Crossfade {
                preview.choose_codec(e.codec);
            }
            (Some(preview), arranged.cut_count)
        } else {
            (None, 0)
        };
        self.pause();
        self.preview = preview;
        self.preview_cut_count = cut_count;
        Ok(())
    }
}

#[cfg(all(test, not(target_arch = "wasm32")))]
mod tests {
    use super::*;

    #[test]
    fn aligned_recordings_can_score_detected_and_planned_retakes() {
        let mut ui = UiEditor::from_parts(
            Audio::mono(
                (0..64_000)
                    .map(|sample| if sample < 24_000 { 0.1 } else { 0.2 })
                    .collect(),
                16_000,
            ),
            Vec::new(),
            "Untranscribed".into(),
            false,
            #[cfg(feature = "whisper")]
            None,
        )
        .unwrap();
        let words = ["we", "began", "we", "began"]
            .into_iter()
            .enumerate()
            .map(|(i, text)| Word {
                text: text.into(),
                start: 0.5 + i as f64 * 0.5,
                end: 0.75 + i as f64 * 0.5,
                paragraph: 0,
            })
            .collect::<Vec<_>>();
        ui.apply_alignment(0, &serde_json::to_string(&words).unwrap())
            .unwrap();
        let snapshot: serde_json::Value = serde_json::from_str(&ui.snapshot()).unwrap();
        let detected = &snapshot["suggestions"][0];
        assert_eq!(detected["kind"], "retake");
        assert_eq!(detected["decision"], "pending");
        assert_eq!(detected["removedTake"], 1);
        let takes = json!([{"start": 0.5, "end": 1.25}, {"start": 1.5, "end": 2.25}]);
        assert_eq!(detected["takes"], takes);
        assert_eq!(ui.score_audio(0, 0, 0).unwrap().len(), 12_000);

        let original = ui.editor.suggestions.clone();
        let shorter = Cut {
            start: 0.5,
            end: 1.25,
        };
        let added = ui.editor.apply_review(Ok(agent::Review {
            codec: Codec::Crossfade,
            track: None,
            source: "AI planner",
            edits: vec![agent::Edit {
                cut: shorter,
                reason: "Keep the pause and the second attempt.".into(),
                warning: Some("seam"),
            }],
            note: None,
        }));
        assert_eq!(added, vec![0]);
        assert_eq!(ui.editor.pending_reviews, [0]);
        let snapshot: serde_json::Value = serde_json::from_str(&ui.snapshot()).unwrap();
        assert_eq!(snapshot["suggestions"].as_array().unwrap().len(), 1);
        let merged = &snapshot["suggestions"][0];
        assert_eq!(merged["kind"], "agent");
        assert_eq!(merged["cut"], json!(shorter));
        assert_eq!(merged["takes"], takes);
        assert_eq!(merged["removedTake"], 1);
        assert_eq!(merged["warning"], "seam");
        assert_ne!(merged["joinContext"], detected["joinContext"]);
        assert_eq!(
            merged["joinContext"],
            json!(score_join(&ui.editor.audio, shorter).unwrap().1)
        );
        assert_eq!(ui.score_audio(0, 0, 0).unwrap().len(), 12_000);
        let audio = &ui.editor.audio;
        let (join, _) = Plan::build(audio, &[shorter], &[])
            .join_excerpt(audio, audio.at(shorter.start))
            .unwrap();
        assert_eq!(ui.score_audio(0, 0, 2).unwrap(), join.mono_at(16_000));
        let target = audio.time(Plan::kept_samples(audio, &[original[0].cut]));
        let request = ui
            .editor
            .agent_request(format!("tighten to {target}s"), 0..4, false);
        assert_eq!(request.suggestions, original);
        let review = agent::run(request, true).unwrap();
        assert!(review.note.is_none());
        assert_eq!(review.edits[0].cut, original[0].cut);

        let planned = Cut {
            start: 1.5,
            end: 2.25,
        };
        let added = ui.editor.apply_review(Ok(agent::Review {
            codec: Codec::Crossfade,
            track: None,
            source: "AI planner",
            edits: vec![agent::Edit {
                cut: planned,
                reason: "Keep the first attempt.".into(),
                warning: None,
            }],
            note: None,
        }));
        assert_eq!(added, vec![1]);
        let snapshot: serde_json::Value = serde_json::from_str(&ui.snapshot()).unwrap();
        let planned = &snapshot["suggestions"][1];
        assert_eq!(planned["kind"], "agent");
        assert_eq!(planned["takes"], takes);
        assert_eq!(planned["removedTake"], 2);
        assert_eq!(ui.score_audio(0, 1, 1).unwrap().len(), 12_000);

        ui.editor.session.focus = Some(0);
        ui.editor.decide_suggestion(Decision::Accepted, &ui.ctx);
        assert_eq!(ui.editor.cuts(), [shorter]);
        let mut reopened = Session::new(original.len());
        let mut adjusted_cuts = BTreeMap::new();
        ui.editor
            .checkpoint()
            .restore(
                &mut reopened,
                &ui.editor.audio,
                &original,
                &mut adjusted_cuts,
            )
            .unwrap();
        assert_eq!(reopened.decisions, [Decision::Accepted]);
        assert!(reopened.manual.is_empty());
        assert_eq!(adjusted_cuts.get(&0), Some(&shorter));

        ui.editor.history(false);
        ui.editor.choose_codec(Codec::Mimi);
        assert_eq!(ui.editor.session.decisions[0], Decision::Pending);
        assert_eq!(ui.editor.review_suggestion(0), original[0]);
        assert!(ui.editor.pending_reviews.contains(&0));
        ui.editor.history(true);
        assert!(ui.editor.cuts().is_empty());
        let mut reopened = Session::new(original.len());
        let mut adjusted_cuts = BTreeMap::new();
        ui.editor
            .checkpoint()
            .restore(
                &mut reopened,
                &ui.editor.audio,
                &original,
                &mut adjusted_cuts,
            )
            .unwrap();
        assert_eq!(reopened.decisions, [Decision::Pending]);
        assert!(adjusted_cuts.is_empty());
    }

    #[test]
    fn scoring_uses_source_retakes_and_a_crossfaded_join() {
        let mut ui = UiEditor::new().unwrap();
        let snapshot: serde_json::Value = serde_json::from_str(&ui.snapshot()).unwrap();
        let (index, retake) = snapshot["suggestions"]
            .as_array()
            .unwrap()
            .iter()
            .enumerate()
            .find(|(_, suggestion)| suggestion["kind"] == "retake")
            .unwrap();
        let takes: [Cut; 2] = serde_json::from_value(retake["takes"].clone()).unwrap();
        assert!(takes[0].end <= takes[1].start);
        let join: [Cut; 2] = serde_json::from_value(retake["joinContext"].clone()).unwrap();
        assert!(join[0].end < join[1].start);
        for clip in 0..=2 {
            assert!(ui.score_audio(0, index, clip).unwrap().len() >= 201);
        }
        assert!(ui.score_audio(1, index, 0).is_err());
    }

    #[test]
    fn desktop_ui_editor_exposes_snapshot_transport_and_codecs() {
        let mut ui = UiEditor::new().expect("demo editor initializes");
        let snapshot: serde_json::Value =
            serde_json::from_str(&ui.snapshot()).expect("valid snapshot json");
        assert_eq!(snapshot["platform"], "desktop");
        assert_eq!(snapshot["codec"], "crossfade");
        assert_eq!(snapshot["effectiveCodec"], "crossfade");
        assert_eq!(snapshot["hasTranscript"], true);
        let codecs = snapshot["codecs"].as_array().expect("codecs array");
        let ids: Vec<_> = codecs.iter().map(|c| c["id"].as_str().unwrap()).collect();
        assert_eq!(ids, vec!["crossfade", "mimi", "speechtokenizer"]);

        let transport: serde_json::Value =
            serde_json::from_str(&ui.transport()).expect("valid transport json");
        assert_eq!(transport["playing"], false);
        assert!(ui.set_codec("crossfade").is_ok());
        assert!(ui.set_codec("unknown").is_err());
    }

    #[test]
    fn desktop_ui_editor_can_review_suggestion_and_export_wav() {
        let mut ui = UiEditor::new().expect("demo editor initializes");
        let snapshot: serde_json::Value =
            serde_json::from_str(&ui.snapshot()).expect("valid snapshot json");
        let pending_index = snapshot["suggestions"]
            .as_array()
            .unwrap()
            .iter()
            .position(|s| s["decision"] == "pending")
            .expect("at least one pending suggestion in demo");
        assert!(ui.review_suggestion(pending_index, true));

        let next_pending = serde_json::from_str::<serde_json::Value>(&ui.snapshot())
            .expect("valid snapshot json")["suggestions"]
            .as_array()
            .unwrap()
            .iter()
            .position(|s| s["decision"] == "pending")
            .expect("second pending suggestion in demo");
        std::thread::sleep(SUGGESTION_DELAY + Duration::from_millis(50));
        assert!(
            ui.review_suggestion(next_pending, false),
            "subsequent skip must succeed once SUGGESTION_DELAY elapses on native"
        );

        let temp =
            std::env::temp_dir().join(format!("tab-audio-bridge-test-{}.wav", std::process::id()));
        let _ = std::fs::remove_file(&temp);
        ui.export_to(&temp);
        assert!(temp.exists(), "exported wav should exist");
        let _ = std::fs::remove_file(&temp);
    }
}
