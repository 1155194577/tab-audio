pub mod agent;
pub mod app;
pub mod audio;
pub mod codec;
pub mod decision_model;
pub mod edit;
pub mod feedback;
pub mod infill;
pub mod input;
#[cfg(not(target_arch = "wasm32"))]
pub mod lesson;
#[cfg(not(target_arch = "wasm32"))]
pub mod ml;
pub mod playback;
pub mod save;
pub mod session;
pub mod transcript;
pub mod transcript_edit;
#[cfg(not(target_arch = "wasm32"))]
pub mod video;
#[cfg(target_arch = "wasm32")]
pub mod web;

use audio::Audio;
#[cfg(not(target_arch = "wasm32"))]
use edit::Cut;
use edit::Word;
use std::error::Error;
#[cfg(not(target_arch = "wasm32"))]
use std::{
    ffi::{OsStr, OsString},
    fs::File,
    path::{Path, PathBuf},
};

pub type AnyResult<T> = Result<T, Box<dyn Error>>;

#[derive(Clone, Copy)]
enum AsrKind {
    Whisper,
    Nemotron,
}

pub fn demo() -> AnyResult<(Audio, Vec<Word>, String)> {
    Ok((
        Audio::demo()?,
        serde_json::from_str(include_str!("../samples/demo.json"))?,
        "A little audio diary".to_owned(),
    ))
}

#[cfg(not(target_arch = "wasm32"))]
pub fn open(input: &Path, trailing: &[OsString]) -> AnyResult<(Audio, Vec<Word>, String)> {
    let audio = Audio::read_wav(input)?;
    let (kind, model) = match trailing {
        [json] if json != "--model" && json != "--nemotron" => {
            let words = serde_json::from_reader(File::open(json)?)?;
            return Ok((audio, words, title(input)));
        }
        [] => {
            // Only consult NEMOTRON_MODEL when this build can actually run it,
            // so a stale variable cannot break a whisper-only build.
            let nemotron = if cfg!(feature = "nemotron") {
                std::env::var_os("NEMOTRON_MODEL").filter(|value| !value.is_empty())
            } else {
                None
            };
            if let Some(model) = nemotron {
                (AsrKind::Nemotron, Some(PathBuf::from(model)))
            } else {
                (
                    AsrKind::Whisper,
                    std::env::var_os("WHISPER_MODEL")
                        .filter(|value| !value.is_empty())
                        .map(PathBuf::from),
                )
            }
        }
        [flag, path] if flag == "--model" => (AsrKind::Whisper, Some(PathBuf::from(path))),
        [flag, path] if flag == "--nemotron" => (AsrKind::Nemotron, Some(PathBuf::from(path))),
        _ => {
            return Err(
                "Expected a transcript JSON file, --model <path>, or --nemotron <path>".into(),
            );
        }
    };
    match kind {
        #[cfg(feature = "nemotron")]
        AsrKind::Nemotron => {
            let model = model.ok_or("Provide --nemotron <model.gguf> or set NEMOTRON_MODEL")?;
            let words = ml::transcribe_nemotron(&audio, &model)?;
            Ok((audio, words, title(input)))
        }
        #[cfg(not(feature = "nemotron"))]
        AsrKind::Nemotron => {
            let _ = model;
            Err("Build with --features nemotron to use --nemotron; alternatively provide transcript JSON".into())
        }
        #[cfg(feature = "whisper")]
        AsrKind::Whisper => {
            let model = model.ok_or("Provide --model <path> or set WHISPER_MODEL")?;
            let words = ml::transcribe(&audio, &model)?;
            Ok((audio, words, title(input)))
        }
        #[cfg(not(feature = "whisper"))]
        AsrKind::Whisper => {
            let _ = model;
            Err(
                "Build with --features whisper to use --model; alternatively provide transcript JSON"
                    .into(),
            )
        }
    }
}

#[cfg(not(target_arch = "wasm32"))]
fn title(path: &Path) -> String {
    path.file_stem()
        .and_then(OsStr::to_str)
        .unwrap_or("Untitled recording")
        .to_owned()
}

#[cfg(not(target_arch = "wasm32"))]
pub fn detect_speech(_audio: &Audio) -> AnyResult<Option<Vec<Cut>>> {
    #[cfg(feature = "silero")]
    if let Some(model) = std::env::var_os("SILERO_MODEL") {
        return ml::silero(_audio, Path::new(&model)).map(Some);
    }
    Ok(None)
}
