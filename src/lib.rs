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
    let model = match trailing {
        [json] if json != "--model" => {
            let words = serde_json::from_reader(File::open(json)?)?;
            return Ok((audio, words, title(input)));
        }
        [] => std::env::var_os("WHISPER_MODEL").map(PathBuf::from),
        [flag, path] if flag == "--model" => Some(PathBuf::from(path)),
        _ => return Err("Expected a transcript JSON file or --model <path>".into()),
    }
    .ok_or("Provide a transcript JSON file or set WHISPER_MODEL and enable the whisper feature")?;
    #[cfg(feature = "whisper")]
    {
        let words = ml::transcribe(&audio, &model)?;
        Ok((audio, words, title(input)))
    }
    #[cfg(not(feature = "whisper"))]
    {
        let _ = model;
        Err(
            "Build with --features whisper to use a model; alternatively provide transcript JSON"
                .into(),
        )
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
