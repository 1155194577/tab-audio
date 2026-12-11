use std::{
    ffi::OsString,
    path::{Path, PathBuf},
    sync::mpsc,
};
use tab_audio::app::bridge::UiEditor;
use tauri::{Manager, State};

type EditorTask = Box<dyn FnOnce(&mut UiEditor) + Send>;

pub struct EditorHandle {
    tx: mpsc::Sender<EditorTask>,
}

impl EditorHandle {
    pub fn spawn(args: Vec<OsString>) -> Result<Self, String> {
        let (tx, rx) = mpsc::channel::<EditorTask>();
        let (ready_tx, ready_rx) = mpsc::sync_channel::<Result<(), String>>(1);
        std::thread::Builder::new()
            .name("tab-audio-editor".into())
            .spawn(move || {
                let mut editor = match create_editor(&args) {
                    Ok(editor) => {
                        let _ = ready_tx.send(Ok(()));
                        editor
                    }
                    Err(error) => {
                        let _ = ready_tx.send(Err(error));
                        return;
                    }
                };
                while let Ok(task) = rx.recv() {
                    task(&mut editor);
                }
            })
            .map_err(|error| error.to_string())?;
        ready_rx
            .recv()
            .map_err(|_| "Editor thread stopped before startup".to_owned())??;
        Ok(Self { tx })
    }

    pub fn call<R, F>(&self, f: F) -> Result<R, String>
    where
        R: Send + 'static,
        F: FnOnce(&mut UiEditor) -> R + Send + 'static,
    {
        let (reply_tx, reply_rx) = mpsc::sync_channel(1);
        self.tx
            .send(Box::new(move |editor| {
                let _ = reply_tx.send(f(editor));
            }))
            .map_err(|_| "Editor thread is no longer running".to_owned())?;
        reply_rx
            .recv()
            .map_err(|_| "Editor thread closed before replying".to_owned())
    }
}

fn create_editor(args: &[OsString]) -> Result<UiEditor, String> {
    match args {
        [] => UiEditor::new(),
        [cmd, input, trailing @ ..] if cmd == "open" => {
            let (audio, words, title) =
                tab_audio::open(Path::new(input), trailing).map_err(|e| e.to_string())?;
            #[cfg(feature = "whisper")]
            let whisper_model = match trailing {
                [flag, model] if flag == "--model" => Some(PathBuf::from(model)),
                _ => std::env::var_os("WHISPER_MODEL").map(PathBuf::from),
            };
            UiEditor::from_parts(
                audio,
                words,
                title,
                false,
                #[cfg(feature = "whisper")]
                whisper_model,
            )
        }
        _ => UiEditor::new(),
    }
}

#[tauri::command]
fn editor_snapshot(state: State<'_, EditorHandle>) -> Result<String, String> {
    state.call(|editor| editor.snapshot())
}

#[tauri::command]
fn editor_transport(state: State<'_, EditorHandle>) -> Result<String, String> {
    state.call(|editor| editor.transport())
}

#[tauri::command]
async fn editor_command(state: State<'_, EditorHandle>, action: String) -> Result<(), String> {
    if action == "export" && std::env::var_os("TAB_AUDIO_EXPORT").is_none() {
        let default_name = state.call(|editor| editor.default_export_name())?;
        if let Some(path) = rfd::FileDialog::new()
            .set_file_name(default_name)
            .add_filter("WAV audio", &["wav"])
            .save_file()
        {
            state.call(move |editor| editor.export_to(&path))?;
        }
        return Ok(());
    }
    if action == "exportDataset" {
        if let Some(path) = rfd::FileDialog::new()
            .set_file_name("tab-audio-feedback.jsonl")
            .add_filter("JSONL", &["jsonl"])
            .save_file()
        {
            state.call(move |editor| editor.export_dataset_to(&path))?;
        }
        return Ok(());
    }
    state.call(move |editor| editor.command(&action))
}

#[tauri::command]
fn editor_set_codec(state: State<'_, EditorHandle>, codec: String) -> Result<(), String> {
    state.call(move |editor| editor.set_codec(&codec))?
}

#[tauri::command]
fn editor_alignment_audio(
    state: State<'_, EditorHandle>,
    revision: u32,
) -> Result<Vec<f32>, String> {
    state.call(move |editor| editor.alignment_audio(revision))?
}

#[tauri::command]
fn editor_apply_alignment(
    state: State<'_, EditorHandle>,
    revision: u32,
    json: String,
) -> Result<(), String> {
    state.call(move |editor| editor.apply_alignment(revision, &json))?
}

#[tauri::command]
fn editor_finish_save(state: State<'_, EditorHandle>) -> Result<(), String> {
    state.call(|editor| editor.finish_save())
}

#[tauri::command]
fn editor_review_suggestion(
    state: State<'_, EditorHandle>,
    index: usize,
    accept: bool,
) -> Result<bool, String> {
    state.call(move |editor| editor.review_suggestion(index, accept))
}

#[tauri::command]
fn editor_seek(state: State<'_, EditorHandle>, time: f64) -> Result<(), String> {
    state.call(move |editor| editor.seek(time))
}

#[tauri::command]
fn editor_jump_word(state: State<'_, EditorHandle>, index: usize) -> Result<(), String> {
    state.call(move |editor| editor.jump_word(index))
}

#[tauri::command]
fn editor_plan(state: State<'_, EditorHandle>, goal: String) -> Result<Option<String>, String> {
    state.call(move |editor| editor.plan(goal))
}

#[tauri::command]
fn editor_completion(
    state: State<'_, EditorHandle>,
    text: String,
) -> Result<Option<String>, String> {
    state.call(move |editor| editor.completion(&text))
}

#[tauri::command]
fn editor_rewrite(
    state: State<'_, EditorHandle>,
    indexes: Vec<u32>,
    goal: Option<String>,
) -> Result<Option<String>, String> {
    state.call(move |editor| editor.rewrite(indexes, goal))
}

#[tauri::command]
fn editor_open_feedback(state: State<'_, EditorHandle>, index: usize) -> Result<bool, String> {
    state.call(move |editor| editor.open_feedback(index))
}

#[tauri::command]
fn editor_save_feedback(
    state: State<'_, EditorHandle>,
    note: String,
) -> Result<Option<String>, String> {
    state.call(move |editor| editor.save_feedback(note))
}

#[tauri::command]
fn editor_cancel_feedback(state: State<'_, EditorHandle>) -> Result<(), String> {
    state.call(|editor| editor.cancel_feedback())
}

#[tauri::command]
fn editor_pause(state: State<'_, EditorHandle>) -> Result<(), String> {
    state.call(|editor| editor.pause())
}

#[tauri::command]
fn editor_set_transcript(
    state: State<'_, EditorHandle>,
    parts: Option<String>,
) -> Result<(), String> {
    state.call(move |editor| editor.set_transcript(parts))?
}

fn ensure_feedback_path(app: &tauri::App) {
    if std::env::var_os("TAB_AUDIO_FEEDBACK").is_some() {
        return;
    }
    if let Ok(dir) = app.path().app_data_dir()
        && std::fs::create_dir_all(&dir).is_ok()
    {
        let path: PathBuf = dir.join("tab-audio-feedback.jsonl");
        // SAFETY: Called once during single-threaded Tauri setup before spawning the editor thread.
        unsafe {
            std::env::set_var("TAB_AUDIO_FEEDBACK", path);
        }
    }
}

pub fn run() {
    let args: Vec<OsString> = std::env::args_os().skip(1).collect();
    tauri::Builder::default()
        .setup(move |app| {
            ensure_feedback_path(app);
            let handle = EditorHandle::spawn(args).map_err(Box::<dyn std::error::Error>::from)?;
            app.manage(handle);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            editor_snapshot,
            editor_transport,
            editor_command,
            editor_set_codec,
            editor_alignment_audio,
            editor_apply_alignment,
            editor_finish_save,
            editor_review_suggestion,
            editor_seek,
            editor_jump_word,
            editor_plan,
            editor_completion,
            editor_rewrite,
            editor_open_feedback,
            editor_save_feedback,
            editor_cancel_feedback,
            editor_pause,
            editor_set_transcript,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Tab Audio");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn editor_handle_runs_commands_on_dedicated_thread() {
        let handle = EditorHandle::spawn(Vec::new()).expect("editor thread starts");
        let snapshot: serde_json::Value =
            serde_json::from_str(&handle.call(|e| e.snapshot()).unwrap()).unwrap();
        assert_eq!(snapshot["platform"], "desktop");
        assert_eq!(snapshot["codec"], "crossfade");
        assert!(handle.call(|e| e.set_codec("crossfade")).unwrap().is_ok());
    }
}
