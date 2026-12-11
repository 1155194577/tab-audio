mod agent;
mod app;
mod audio;
mod codec;
mod decision_model;
mod edit;
mod feedback;
mod infill;
mod input;
#[cfg(not(target_arch = "wasm32"))]
mod ml;
mod playback;
mod save;
mod session;
mod transcript;
#[cfg(any(test, target_arch = "wasm32"))]
mod transcript_edit;
#[cfg(target_arch = "wasm32")]
mod web;

use audio::Audio;
use edit::Word;
use std::error::Error;
#[cfg(not(target_arch = "wasm32"))]
use std::{
    ffi::{OsStr, OsString},
    fs::File,
    path::{Path, PathBuf},
    sync::Arc,
};
#[cfg(not(target_arch = "wasm32"))]
use {audio::Plan, edit::Cut};

pub type AnyResult<T> = Result<T, Box<dyn Error>>;

fn demo() -> AnyResult<(Audio, Vec<Word>, String)> {
    Ok((
        Audio::demo()?,
        serde_json::from_str(include_str!("../samples/demo.json"))?,
        "A little audio diary".to_owned(),
    ))
}

#[cfg(target_arch = "wasm32")]
fn main() {}

#[cfg(not(target_arch = "wasm32"))]
fn main() {
    if let Err(error) = run() {
        eprintln!("tab-audio: {error}");
        std::process::exit(1);
    }
}

#[cfg(not(target_arch = "wasm32"))]
fn run() -> AnyResult<()> {
    let args: Vec<OsString> = std::env::args_os().skip(1).collect();
    match args.as_slice() {
        [flag] if flag == "--help" || flag == "-h" => {
            println!(
                "tab-audio [open <wav> [transcript.json] [--model whisper.bin]]\n\
                tab-audio export <in.wav> <cuts.json> <out.wav>\n\
                tab-audio codec <mimi|speechtokenizer> <in.wav> <cuts.json> <new-output-dir>"
            );
            return Ok(());
        }
        [cmd, input, edits, output] if cmd == "export" => {
            let audio = Audio::read_wav(Path::new(input))?;
            let cuts: Vec<Cut> = serde_json::from_reader(File::open(edits)?)?;
            Plan::build(&audio, &cuts, &[]).write(&audio, File::create_new(output)?)?;
            println!("Wrote {}", Path::new(output).display());
            return Ok(());
        }
        [cmd, name, input, edits, output] if cmd == "codec" => {
            return codec::benchmark(name, Path::new(input), Path::new(edits), Path::new(output));
        }
        _ => {}
    }
    let bundled = args.is_empty();
    let (audio, words, title) = match args.as_slice() {
        [] => demo()?,
        [cmd, input, trailing @ ..] if cmd == "open" => open(Path::new(input), trailing)?,
        _ => return Err("Invalid arguments; use --help".into()),
    };
    edit::validate(&words, audio.duration())?;
    #[cfg(feature = "whisper")]
    let whisper_model = match args.as_slice() {
        [cmd, _, flag, model] if cmd == "open" && flag == "--model" => Some(PathBuf::from(model)),
        _ => std::env::var_os("WHISPER_MODEL").map(PathBuf::from),
    };
    let speech = detect_speech(&audio)?;
    let suggestions = edit::suggestions(&words, |gap| {
        audio.breath_in(gap, |gap| match &speech {
            Some(regions) => {
                let interior = Cut {
                    start: gap.start + 0.05,
                    end: gap.end - 0.05,
                };
                regions.iter().any(|r| r.overlaps(interior))
            }
            None => audio.energy_speech(gap),
        })
    });
    let options = eframe::NativeOptions {
        viewport: eframe::egui::ViewportBuilder::default()
            .with_inner_size([1160.0, 950.0])
            .with_min_inner_size([760.0, 565.0]),
        ..Default::default()
    };
    eframe::run_native(
        "Tab Audio",
        options,
        Box::new(move |cc| {
            Ok(Box::new(app::Editor::new(
                &cc.egui_ctx,
                Arc::new(audio),
                words,
                suggestions,
                title,
                bundled,
                #[cfg(feature = "whisper")]
                whisper_model,
            )))
        }),
    )
    .map_err(|e| e.to_string().into())
}

#[cfg(not(target_arch = "wasm32"))]
fn open(input: &Path, trailing: &[OsString]) -> AnyResult<(Audio, Vec<Word>, String)> {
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
fn detect_speech(_audio: &Audio) -> AnyResult<Option<Vec<Cut>>> {
    #[cfg(feature = "silero")]
    if let Some(model) = std::env::var_os("SILERO_MODEL") {
        return ml::silero(_audio, Path::new(&model)).map(Some);
    }
    Ok(None)
}
