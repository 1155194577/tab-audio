#[cfg(target_arch = "wasm32")]
pub use tab_audio::app::browser::BrowserEditor;

#[cfg(not(target_arch = "wasm32"))]
use std::{ffi::OsString, fs::File, path::Path, sync::Arc};
#[cfg(not(target_arch = "wasm32"))]
use tab_audio::{
    AnyResult, app,
    audio::{Audio, Plan},
    codec, demo, detect_speech, edit,
    edit::Cut,
    open,
};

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
                "tab-audio [open <wav> [transcript.json] [--model whisper.bin] [--nemotron model.gguf]]\n\
                tab-audio export <in.wav> <cuts.json> <out.wav>\n\
                tab-audio video <in.wav> <words.json> [scenes.json] <out.mp4>\n\
                tab-audio lesson <lesson.json> <out-dir> [--tts fish|espeak] [--platforms douyin,bilibili]\n\
                tab-audio codec <mimi|speechtokenizer> <in.wav> <cuts.json> <new-output-dir>"
            );
            return Ok(());
        }
        [cmd, input, words, output] if cmd == "video" => {
            return tab_audio::video::render_file(
                Path::new(input),
                Path::new(words),
                None,
                Path::new(output),
            );
        }
        [cmd, input, words, plan, output] if cmd == "video" => {
            return tab_audio::video::render_file(
                Path::new(input),
                Path::new(words),
                Some(Path::new(plan)),
                Path::new(output),
            );
        }
        [cmd, input, edits, output] if cmd == "export" => {
            let audio = Audio::read_wav(Path::new(input))?;
            let cuts: Vec<Cut> = serde_json::from_reader(File::open(edits)?)?;
            Plan::build(&audio, &cuts, &[]).write(&audio, File::create_new(output)?)?;
            println!("Wrote {}", Path::new(output).display());
            return Ok(());
        }
        [cmd, rest @ ..] if cmd == "lesson" => {
            return tab_audio::lesson::run(rest);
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
        [cmd, _, flag, model] if cmd == "open" && flag == "--model" => {
            Some(std::path::PathBuf::from(model))
        }
        _ => std::env::var_os("WHISPER_MODEL").map(std::path::PathBuf::from),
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
