export function isTauri(win = globalThis.window) {
  return Boolean(win?.__TAURI_INTERNALS__ && typeof win.__TAURI_INTERNALS__.invoke === "function");
}

export function createWasmEngine(raw) {
  return {
    isDesktop: false,
    async snapshot() {
      return JSON.parse(raw.snapshot());
    },
    async transport() {
      return JSON.parse(raw.transport());
    },
    recordingFeedback() {
      return raw.recording_feedback();
    },
    async command(action) {
      raw.command(action);
    },
    async setCodec(codec) {
      raw.set_codec(codec);
    },
    async alignmentAudio(revision) {
      return raw.alignment_audio(revision);
    },
    async scoreAudio(revision, index, clip) {
      return raw.score_audio(revision, index, clip);
    },
    async applyAlignment(revision, json) {
      raw.apply_alignment(revision, json);
    },
    async finishSave() {
      raw.finish_save();
    },
    async reviewSuggestion(index, accept, draftOnly = false) {
      return Boolean(raw.review_suggestion(index, accept, draftOnly));
    },
    async seek(time) {
      raw.seek(time);
    },
    async jumpWord(index) {
      raw.jump_word(index);
    },
    planInput(goal, scope) {
      return raw.plan_input(goal, scope);
    },
    async plan(goal, proposals, scope) {
      return raw.plan(goal, proposals, scope);
    },
    async completion(text) {
      return raw.completion(text) ?? null;
    },
    async rewrite(indexes, goal) {
      return raw.rewrite(Uint32Array.from(indexes), goal) ?? null;
    },
    async openFeedback(index) {
      return Boolean(raw.open_feedback(index));
    },
    async saveFeedback(note) {
      return raw.save_feedback(note) ?? null;
    },
    async cancelFeedback() {
      raw.cancel_feedback();
    },
    async pause() {
      raw.pause();
    },
    async setTranscript(parts) {
      raw.set_transcript(parts);
    },
  };
}

export function createTauriEngine(invoke) {
  return {
    isDesktop: true,
    async snapshot() {
      return JSON.parse(await invoke("editor_snapshot"));
    },
    async transport() {
      return JSON.parse(await invoke("editor_transport"));
    },
    async command(action) {
      await invoke("editor_command", { action });
    },
    async setCodec(codec) {
      await invoke("editor_set_codec", { codec });
    },
    async alignmentAudio(revision) {
      const samples = await invoke("editor_alignment_audio", { revision });
      return samples instanceof Float32Array ? samples : Float32Array.from(samples);
    },
    async applyAlignment(revision, json) {
      await invoke("editor_apply_alignment", { revision, json });
    },
    async finishSave() {
      await invoke("editor_finish_save");
    },
    async reviewSuggestion(index, accept) {
      return Boolean(await invoke("editor_review_suggestion", { index, accept }));
    },
    async seek(time) {
      await invoke("editor_seek", { time });
    },
    async jumpWord(index) {
      await invoke("editor_jump_word", { index });
    },
    async plan(goal) {
      return (await invoke("editor_plan", { goal })) ?? null;
    },
    async completion(text) {
      return (await invoke("editor_completion", { text })) ?? null;
    },
    async rewrite(indexes, goal) {
      return (await invoke("editor_rewrite", {
        indexes: Array.from(indexes),
        goal: goal ?? null,
      })) ?? null;
    },
    async openFeedback(index) {
      return Boolean(await invoke("editor_open_feedback", { index }));
    },
    async saveFeedback(note) {
      return (await invoke("editor_save_feedback", { note })) ?? null;
    },
    async cancelFeedback() {
      await invoke("editor_cancel_feedback");
    },
    async pause() {
      await invoke("editor_pause");
    },
    async setTranscript(parts) {
      await invoke("editor_set_transcript", { parts: parts ?? null });
    },
  };
}
