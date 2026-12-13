//! One-click educational short videos.
//!
//! A teacher (or their coding agent) authors a lesson storyboard as JSON;
//! Tab Audio synthesizes the narration, derives word timings, renders a
//! word-synced video per platform, and packages the files a teacher needs to
//! post: video, cover, subtitles, and caption text with citations.

use crate::edit::Word;
use std::path::{Path, PathBuf};
use std::process::Command;

use serde::Deserialize;

#[derive(Deserialize)]
pub struct Lesson {
    pub title: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_platforms")]
    pub platforms: Vec<String>,
    #[serde(default)]
    pub language: String,
    #[serde(default)]
    pub bgm: Option<String>,
    #[serde(default)]
    pub citations: Vec<String>,
    #[serde(default)]
    pub unverified: Vec<String>,
    pub scenes: Vec<LessonScene>,
}

fn default_platforms() -> Vec<String> {
    vec!["douyin".to_owned()]
}

#[derive(Deserialize)]
pub struct LessonScene {
    pub narration: String,
    #[serde(default)]
    pub on_screen: Vec<String>,
    #[serde(default)]
    pub background: Option<String>,
}

/// Split narration into spoken tokens. Whitespace languages split on spaces;
/// otherwise (Chinese and other scripts) on single characters.
fn spoken_tokens(narration: &str) -> Vec<String> {
    if narration.chars().any(char::is_whitespace) {
        narration
            .split_whitespace()
            .filter(|t| !t.is_empty())
            .map(str::to_owned)
            .collect()
    } else {
        narration.chars().map(|c| c.to_string()).collect()
    }
}

/// Spread narration tokens across a scene's audio span, weighted by token
/// length, with a short pause after sentence endings.
pub fn allocate_words(narration: &str, start: f64, duration: f64) -> Vec<(String, f64, f64)> {
    let tokens = spoken_tokens(narration);
    if tokens.is_empty() || duration <= 0.0 {
        return Vec::new();
    }
    let weights: Vec<f64> = tokens
        .iter()
        .map(|t| t.chars().count().max(1) as f64)
        .collect();
    let total: f64 = weights.iter().sum();
    let speech = duration * 0.88;
    let pause = duration * 0.05;
    let sentence_end = |token: &str| token.ends_with(['.', '!', '?', '。', '！', '？']);
    let clause_end =
        |token: &str| token.ends_with(['.', '!', '?', ';', ',', '。', '！', '？', '；', '，']);
    let mut spans: Vec<f64> = tokens
        .iter()
        .zip(&weights)
        .map(|(token, weight)| {
            let mut span = weight / total * speech;
            if clause_end(token) {
                span += pause * 0.5;
            }
            span
        })
        .collect();
    let advances: Vec<f64> = tokens
        .iter()
        .map(|token| if sentence_end(token) { pause } else { 0.0 })
        .collect();
    // Punctuation extras can push the budget past the audio span; normalize
    // so every token still gets time instead of dropping the tail.
    let raw: f64 = spans.iter().sum::<f64>() + advances.iter().sum::<f64>();
    let scale = if raw > duration { duration / raw } else { 1.0 };
    let mut words = Vec::new();
    let mut t = start;
    let end = start + duration;
    for ((token, span), advance) in tokens.iter().zip(spans.iter_mut()).zip(&advances) {
        let span = (*span * scale).min(end - t);
        if span <= 0.0 {
            break;
        }
        words.push((token.clone(), t, t + span));
        t += span + advance * scale;
    }
    words
}

fn scene_gap_samples() -> usize {
    16000 / 4
}

fn synthesis_dir(out_dir: &Path) -> PathBuf {
    out_dir.join("narration")
}

fn synthesize_espeak(text: &str, language: &str, path: &Path) -> crate::AnyResult<()> {
    let status = Command::new("espeak-ng")
        .args([
            "-v",
            if language.is_empty() { "en" } else { language },
            "-s",
            "150",
            "-w",
        ])
        .arg(path)
        .arg(text)
        .status()?;
    if !status.success() {
        return Err(format!("espeak-ng failed with status {status}").into());
    }
    Ok(())
}

fn synthesize_fish(text: &str, path: &Path) -> crate::AnyResult<()> {
    let key =
        std::env::var("FISH_API_KEY").map_err(|_| "fish TTS needs FISH_API_KEY".to_string())?;
    let response = reqwest::blocking::Client::new()
        .post("https://api.fish.audio/v1/tts")
        .header("Authorization", format!("Bearer {key}"))
        .header("model", "s1")
        .json(&serde_json::json!({ "text": text, "format": "wav", "normalize": true }))
        .send()?;
    if !response.status().is_success() {
        return Err(format!("fish TTS failed: HTTP {}", response.status()).into());
    }
    std::fs::write(path, response.bytes()?)?;
    Ok(())
}

fn srt_time(seconds: f64) -> String {
    let total = (seconds.max(0.0) * 1000.0).round() as u64;
    format!(
        "{:02}:{:02}:{:02},{:03}",
        total / 3_600_000,
        total / 60_000 % 60,
        total / 1000 % 60,
        total % 1000
    )
}

/// Scene index paired with its word tokens and timings.
type TimedScene = (usize, Vec<(String, f64, f64)>);

/// Group timed words into subtitle cues: a cue ends at a sentence ending or at
/// the end of a scene.
fn srt_from_scenes(timed: &[TimedScene]) -> String {
    let mut srt = String::new();
    let mut cue = 1;
    for (_, words) in timed {
        let mut text = String::new();
        let mut start = 0.0;
        let mut end = 0.0;
        for (token, w_start, w_end) in words {
            if text.is_empty() {
                start = *w_start;
            }
            if !text.is_empty() {
                text.push(' ');
            }
            text.push_str(token);
            end = *w_end;
            if token.ends_with(['.', '!', '?', '。', '！', '？']) {
                srt.push_str(&format!(
                    "{cue}\n{} --> {}\n{text}\n\n",
                    srt_time(start),
                    srt_time(end)
                ));
                cue += 1;
                text = String::new();
            }
        }
        if !text.is_empty() {
            srt.push_str(&format!(
                "{cue}\n{} --> {}\n{text}\n\n",
                srt_time(start),
                srt_time(end)
            ));
            cue += 1;
        }
    }
    srt
}

fn platform_size(platform: &str) -> crate::AnyResult<crate::video::RenderSize> {
    match platform {
        "douyin" | "shipinhao" | "weixin" | "xiaohongshu" | "tiktok" | "reels" => {
            Ok(crate::video::PORTRAIT)
        }
        "bilibili" | "youtube" | "landscape" => Ok(crate::video::LANDSCAPE),
        other => Err(format!(
            "unknown platform {other:?}; known: douyin, shipinhao, weixin, xiaohongshu, tiktok, reels, bilibili, youtube, landscape"
        )
        .into()),
    }
}

fn write_cover(
    video: &Path,
    title: &str,
    out: &Path,
    size: crate::video::RenderSize,
) -> crate::AnyResult<()> {
    let font = crate::video::font_file();
    let mut filters = vec![format!(
        "scale={w}:{h}:force_original_aspect_ratio=increase,crop={w}:{h}",
        w = size.width,
        h = size.height
    )];
    if let Some(font) = font {
        let font = crate::video::escape_drawtext(&font.display().to_string());
        filters.push(format!(
            "drawtext=fontfile='{font}':text='{}':expansion=none:fontsize=76:fontcolor=white:borderw=6:\\
             bordercolor=black@0.65:x=(w-text_w)/2:y=0.07*h",
            crate::video::escape_drawtext(title)
        ));
    }
    let status = Command::new(std::env::var_os("FFMPEG_BIN").unwrap_or_else(|| "ffmpeg".into()))
        .args(["-y", "-v", "error", "-ss", "0.4", "-i"])
        .arg(video)
        .args(["-frames:v", "1", "-vf", &filters.join(",")])
        .arg(out)
        .status()?;
    if !status.success() {
        return Err(format!("cover render failed with status {status}").into());
    }
    Ok(())
}

fn write_post(lesson: &Lesson, platform: &str, out: &Path) -> crate::AnyResult<()> {
    let mut post = format!("{}\n\n{}", lesson.title, lesson.description);
    if !lesson.citations.is_empty() {
        post.push_str("\n\nSources:\n");
        for citation in &lesson.citations {
            post.push_str(&format!("- {citation}\n"));
        }
    }
    if !lesson.unverified.is_empty() {
        post.push_str("\nUnverified (not found in the provided sources):\n");
        for item in &lesson.unverified {
            post.push_str(&format!("- {item}\n"));
        }
    }
    post.push_str(&format!("\n#{} #education", platform));
    std::fs::write(out, post)?;
    Ok(())
}

fn parse_tts(args: &[std::ffi::OsString]) -> crate::AnyResult<&'static str> {
    for pair in args.windows(2) {
        if pair[0] == "--tts" {
            return match pair[1].to_str() {
                Some("fish") => Ok("fish"),
                Some("espeak") => Ok("espeak"),
                other => Err(format!("unknown --tts {other:?}; use fish or espeak").into()),
            };
        }
    }
    if std::env::var_os("FISH_API_KEY").is_some() {
        Ok("fish")
    } else {
        Ok("espeak")
    }
}

fn platforms_of(lesson: &Lesson, args: &[std::ffi::OsString]) -> crate::AnyResult<Vec<String>> {
    for pair in args.windows(2) {
        if pair[0] == "--platforms" {
            let list = pair[1].to_str().ok_or("--platforms must be UTF-8")?;
            return Ok(list.split(',').map(str::trim).map(str::to_owned).collect());
        }
    }
    if lesson.platforms.is_empty() {
        return Err("lesson has no platforms".into());
    }
    Ok(lesson.platforms.clone())
}

/// Run the `lesson` subcommand: `tab-audio lesson <lesson.json> <out-dir>
/// [--tts fish|espeak] [--platforms douyin,bilibili]`.
pub fn run(args: &[std::ffi::OsString]) -> crate::AnyResult<()> {
    let mut lesson_path: Option<PathBuf> = None;
    let mut out_dir: Option<PathBuf> = None;
    for arg in args {
        if arg == "--tts" || arg == "--platforms" {
            continue;
        }
        let path = PathBuf::from(arg);
        if lesson_path.is_none() {
            lesson_path = Some(path);
        } else if out_dir.is_none() {
            out_dir = Some(path);
        }
    }
    let lesson_path = lesson_path.ok_or("usage: lesson <lesson.json> <out-dir>")?;
    let out_dir = out_dir.ok_or("usage: lesson <lesson.json> <out-dir>")?;
    let lesson: Lesson = serde_json::from_reader(std::fs::File::open(&lesson_path)?)?;
    if lesson.scenes.is_empty() {
        return Err("lesson has no scenes".into());
    }
    let tts = parse_tts(args)?;
    let platforms = platforms_of(&lesson, args)?;

    std::fs::create_dir_all(synthesis_dir(&out_dir))?;
    let mut timed: Vec<TimedScene> = Vec::new();
    let mut video_scenes: Vec<crate::video::Scene> = Vec::new();
    let mut words: Vec<Word> = Vec::new();
    let mut narration = std::fs::File::create(out_dir.join("narration.wav"))?;
    let mut writer = hound::WavWriter::new(
        &mut narration,
        hound::WavSpec {
            channels: 1,
            sample_rate: 16000,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        },
    )?;
    let mut cursor = 0.0_f64;

    for (index, scene) in lesson.scenes.iter().enumerate() {
        let scene_wav = synthesis_dir(&out_dir).join(format!("scene-{index:02}.wav"));
        match tts {
            "fish" => synthesize_fish(&scene.narration, &scene_wav)?,
            _ => synthesize_espeak(&scene.narration, &lesson.language, &scene_wav)?,
        }
        let audio = crate::audio::Audio::read_wav(&scene_wav)?;
        let samples = audio.mono_at(16000);
        let duration = samples.len() as f64 / 16000.0;
        let start = cursor;
        for sample in &samples {
            writer.write_sample((sample.clamp(-1.0, 1.0) * 32767.0) as i16)?;
        }
        for _ in 0..scene_gap_samples() {
            writer.write_sample(0)?;
        }
        cursor = start + duration + scene_gap_samples() as f64 / 16000.0;

        let allocated = allocate_words(&scene.narration, start, duration);
        for (token, w_start, w_end) in &allocated {
            words.push(Word {
                text: token.clone(),
                start: *w_start,
                end: *w_end,
                paragraph: index,
            });
        }
        timed.push((index, allocated));
        video_scenes.push(crate::video::Scene {
            start,
            end: start + duration,
            background: scene.background.clone(),
            background_fps: 30.0,
            on_screen: scene.on_screen.clone(),
        });
    }
    writer.finalize()?;
    drop(narration);
    let narration_wav = out_dir.join("narration.wav");
    let bgm = lesson.bgm.as_ref().map(PathBuf::from);

    for platform in &platforms {
        let size = platform_size(platform)?;
        let dir = out_dir.join(platform);
        std::fs::create_dir_all(&dir)?;
        let video = dir.join("video.mp4");
        crate::video::render(
            &narration_wav,
            &words,
            &video_scenes,
            size,
            bgm.as_deref(),
            &video,
        )?;
        std::fs::write(dir.join("subtitles.srt"), srt_from_scenes(&timed))?;
        write_cover(&video, &lesson.title, &dir.join("cover.png"), size)?;
        write_post(&lesson, platform, &dir.join("post.txt"))?;
        println!("Wrote {}", dir.display());
    }
    Ok(())
}

#[cfg(all(test, not(target_arch = "wasm32")))]
mod tests {
    use super::*;

    #[test]
    fn allocation_is_monotonic_and_bounded() {
        let words = allocate_words("Plants make food. Sunlight powers it!", 2.0, 4.0);
        assert!(!words.is_empty());
        assert!(words.first().unwrap().1 >= 2.0);
        assert!(words.last().unwrap().2 <= 6.0 + 1e-9);
        for pair in words.windows(2) {
            assert!(pair[1].1 >= pair[0].2 - 1e-9);
        }
        assert_eq!(words.iter().filter(|(t, _, _)| t == "food.").count(), 1);
    }

    #[test]
    fn allocation_keeps_every_token_with_many_punctuation_marks() {
        let narration =
            "First, second, third, fourth, fifth, sixth, seventh. Eighth, ninth! Tenth?";
        let tokens = narration.split_whitespace().count();
        let words = allocate_words(narration, 0.0, 3.0);
        assert_eq!(words.len(), tokens);
        assert!(words.last().unwrap().2 <= 3.0 + 1e-9);
        for pair in words.windows(2) {
            assert!(pair[1].1 >= pair[0].2 - 1e-9);
        }
    }

    #[test]
    fn cjk_narration_splits_into_characters() {
        let words = allocate_words("植物制造养分", 0.0, 2.0);
        assert_eq!(words.len(), 6);
        assert_eq!(words[0].0, "植");
        assert_eq!(words[5].0, "分");
    }

    #[test]
    fn srt_cues_split_on_sentence_endings() {
        let timed = vec![(
            0,
            vec![
                ("Plants".to_owned(), 0.0, 0.4),
                ("make".to_owned(), 0.4, 0.8),
                ("food.".to_owned(), 0.8, 1.2),
                ("Sunlight".to_owned(), 1.3, 1.8),
                ("helps.".to_owned(), 1.8, 2.2),
            ],
        )];
        let srt = srt_from_scenes(&timed);
        assert!(srt.contains("1\n00:00:00,000 --> 00:00:01,200\nPlants make food."));
        assert!(srt.contains("2\n00:00:01,300 --> 00:00:02,200\nSunlight helps."));
    }

    #[test]
    fn srt_time_formats_milliseconds() {
        assert_eq!(srt_time(3661.5), "01:01:01,500");
        assert_eq!(srt_time(0.0), "00:00:00,000");
    }

    #[test]
    fn platform_sizes_map_to_orientation() {
        assert_eq!(platform_size("douyin").unwrap().height, 1920);
        assert_eq!(platform_size("bilibili").unwrap().height, 720);
        assert!(platform_size("weibo").is_err());
    }
}
