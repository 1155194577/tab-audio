//! Render a word-synced video from a voice track.
//!
//! The scene plan is a list of time ranges; captions and the token-timeline
//! visualization are placed at exact word boundaries, so the video can never
//! drift from the audio. Frames are piped as raw RGB to ffmpeg.

use crate::edit::Word;
use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};

pub const WIDTH: u32 = 1280;
pub const HEIGHT: u32 = 720;
pub const FPS: u32 = 30;

#[derive(Clone, Copy, Debug, serde::Deserialize, serde::Serialize)]
pub struct Scene {
    pub start: f64,
    pub end: f64,
}

/// Split words into scenes on pauses of at least `gap` seconds, covering the
/// whole recording.
pub fn plan_scenes(words: &[Word], duration: f64, gap: f64) -> Vec<Scene> {
    let mut scenes = Vec::new();
    let mut start = 0.0;
    for pair in words.windows(2) {
        if pair[1].start - pair[0].end >= gap {
            scenes.push(Scene {
                start,
                end: pair[0].end.min(duration),
            });
            start = pair[1].start;
        }
    }
    scenes.push(Scene {
        start,
        end: duration,
    });
    scenes
}

struct Palette {
    top: (u8, u8, u8),
    bottom: (u8, u8, u8),
}

const PALETTES: [Palette; 4] = [
    Palette {
        top: (20, 18, 24),
        bottom: (45, 36, 56),
    },
    Palette {
        top: (24, 18, 30),
        bottom: (56, 48, 67),
    },
    Palette {
        top: (18, 20, 28),
        bottom: (40, 48, 67),
    },
    Palette {
        top: (28, 18, 24),
        bottom: (67, 48, 60),
    },
];

fn lerp(a: u8, b: u8, t: f64) -> u8 {
    (a as f64 + (b as f64 - a as f64) * t).round() as u8
}

fn font_file() -> Option<std::path::PathBuf> {
    if let Some(font) = std::env::var_os("TAB_AUDIO_FONT") {
        return Some(std::path::PathBuf::from(font));
    }
    [
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        "/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf",
        "/System/Library/Fonts/Helvetica.ttc",
        "/Library/Fonts/Arial Bold.ttf",
    ]
    .into_iter()
    .map(std::path::PathBuf::from)
    .find(|path| path.is_file())
}

fn drawtext_word(text: &str, start: f64, end: f64, font: &Path) -> String {
    let text = text.replace('\'', "\u{2019}").replace('\\', "");
    format!(
        "drawtext=fontfile={}:text='{}':fontsize=120:fontcolor=0xf3eef7:\
         x=(w-text_w)/2:y=(h-text_h)/2-80:enable='between(t,{start:.3},{end:.3})'",
        font.display(),
        text
    )
}

/// Render `wav` with `words` and `scenes` into an mp4 at `output`.
pub fn render(wav: &Path, words: &[Word], scenes: &[Scene], output: &Path) -> crate::AnyResult<()> {
    let duration = crate::audio::Audio::read_wav(wav)?.duration();
    let first = words.first().ok_or("transcript has no words")?;
    if !(first.start >= 0.0 && words.last().is_some_and(|w| w.end <= duration + 1.0)) {
        return Err("transcript does not match the audio duration".into());
    }
    let font = font_file();
    let frames = (duration * FPS as f64).ceil() as u64;

    let mut filters: Vec<String> = Vec::new();
    if let Some(font) = &font {
        for (i, word) in words.iter().enumerate() {
            let end = words
                .get(i + 1)
                .map_or(duration.min(word.end + 0.4), |next| next.start)
                .max(word.end);
            filters.push(drawtext_word(&word.text, word.start, end, font));
        }
    }
    let filter_complex = if filters.is_empty() {
        "[0:v]null[v]".to_owned()
    } else {
        format!("[0:v]{}[v]", filters.join(","))
    };

    let ffmpeg = std::env::var_os("FFMPEG_BIN").unwrap_or_else(|| "ffmpeg".into());
    let mut child = Command::new(ffmpeg)
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgb24",
            "-s",
            &format!("{WIDTH}x{HEIGHT}"),
            "-r",
            &FPS.to_string(),
            "-i",
            "pipe:0",
            "-i",
        ])
        .arg(wav)
        .args([
            "-filter_complex",
            &filter_complex,
            "-map",
            "[v]",
            "-map",
            "1:a",
        ])
        .args([
            "-c:v",
            "libx264",
            "-preset",
            "fast",
            "-crf",
            "20",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "160k",
            "-movflags",
            "+faststart",
            "-shortest",
        ])
        .arg(output)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()?;
    let mut stdin = child.stdin.take().ok_or("cannot pipe frames to ffmpeg")?;

    let mut frame = vec![0u8; (WIDTH * HEIGHT * 3) as usize];
    for f in 0..frames {
        let t = f as f64 / FPS as f64;
        paint_frame(&mut frame, words, scenes, duration, t);
        stdin.write_all(&frame)?;
    }
    drop(stdin);
    let result = child.wait()?;
    if !result.success() {
        return Err(format!("ffmpeg failed with status {result}").into());
    }
    Ok(())
}

fn active_word(words: &[Word], duration: f64, t: f64) -> usize {
    let mut current = words.partition_point(|w| w.start <= t);
    if current > 0 {
        current -= 1;
    }
    let active_until = words
        .get(current + 1)
        .map_or(duration.min(words[current].end + 0.4), |next| next.start);
    if t > active_until {
        return usize::MAX;
    }
    current
}

fn paint_frame(frame: &mut [u8], words: &[Word], scenes: &[Scene], duration: f64, t: f64) {
    let scene_index = scenes.partition_point(|s| s.start <= t).saturating_sub(1);
    let palette = &PALETTES[scene_index % PALETTES.len()];
    for y in 0..HEIGHT {
        let k = y as f64 / HEIGHT as f64;
        let (r, g, b) = (
            lerp(palette.top.0, palette.bottom.0, k),
            lerp(palette.top.1, palette.bottom.1, k),
            lerp(palette.top.2, palette.bottom.2, k),
        );
        for x in 0..WIDTH {
            let i = ((y * WIDTH + x) * 3) as usize;
            frame[i] = r;
            frame[i + 1] = g;
            frame[i + 2] = b;
        }
    }

    let active = active_word(words, duration, t);
    let margin = 60.0_f64;
    let scale = (WIDTH as f64 - 2.0 * margin) / duration;
    let band_top = 460.0;
    let band_bottom = 650.0;
    let rows = scenes.len().max(1);
    let row_gap = 6.0;
    let row_height = ((band_bottom - band_top - row_gap * (rows - 1) as f64) / rows as f64)
        .min(26.0)
        .max(6.0);
    for (row, scene) in scenes.iter().enumerate() {
        let y = band_top + row as f64 * (row_height + row_gap);
        for (wi, word) in words.iter().enumerate() {
            if word.start < scene.start || word.start >= scene.end {
                continue;
            }
            let x0 = margin + word.start * scale;
            let x1 = (margin + word.end.max(word.start + 0.02) * scale).max(x0 + 3.0);
            let color = if wi == active {
                (208, 188, 255)
            } else if t >= word.end {
                (101, 85, 143)
            } else {
                (73, 69, 79)
            };
            let glow = if wi == active { 2.0 } else { 0.0 };
            fill_rect(
                frame,
                x0 - glow,
                y - glow,
                (x1 - x0) + 2.0 * glow,
                row_height + 2.0 * glow,
                color,
            );
        }
    }

    let progress = t / duration * WIDTH as f64;
    fill_rect(
        frame,
        0.0,
        (HEIGHT - 6) as f64,
        progress,
        6.0,
        (208, 188, 255),
    );
}

fn fill_rect(frame: &mut [u8], x0: f64, y0: f64, width: f64, height: f64, color: (u8, u8, u8)) {
    let x0 = x0.max(0.0);
    let y0 = y0.max(0.0);
    let x1 = (x0 + width).min(WIDTH as f64);
    let y1 = (y0 + height).min(HEIGHT as f64);
    for y in y0 as u32..y1 as u32 {
        for x in x0 as u32..x1 as u32 {
            let i = ((y * WIDTH + x) * 3) as usize;
            frame[i] = color.0;
            frame[i + 1] = color.1;
            frame[i + 2] = color.2;
        }
    }
}

pub fn render_file(
    wav: &Path,
    words_path: &Path,
    plan: Option<&Path>,
    output: &Path,
) -> crate::AnyResult<()> {
    let words: Vec<Word> = serde_json::from_reader(std::fs::File::open(words_path)?)?;
    let duration = crate::audio::Audio::read_wav(wav)?.duration();
    let scenes = match plan {
        Some(path) => serde_json::from_reader(std::fs::File::open(path)?)?,
        None => plan_scenes(&words, duration, 0.4),
    };
    render(wav, &words, &scenes, output)
}

#[cfg(all(test, not(target_arch = "wasm32")))]
mod tests {
    use super::*;

    fn word(text: &str, start: f64, end: f64) -> Word {
        Word {
            text: text.to_owned(),
            start,
            end,
            paragraph: 0,
        }
    }

    #[test]
    fn scenes_split_on_long_pauses() {
        let words = [
            word("a", 0.0, 0.5),
            word("b", 0.6, 1.0),
            word("c", 1.8, 2.2),
        ];
        let scenes = plan_scenes(&words, 3.0, 0.4);
        assert_eq!(scenes.len(), 2);
        assert_eq!((scenes[0].start, scenes[0].end), (0.0, 1.0));
        assert_eq!((scenes[1].start, scenes[1].end), (1.8, 3.0));
    }

    #[test]
    fn one_scene_without_pauses() {
        let words = [word("a", 0.0, 0.5), word("b", 0.55, 1.0)];
        let scenes = plan_scenes(&words, 1.0, 0.4);
        assert_eq!(scenes.len(), 1);
        assert_eq!((scenes[0].start, scenes[0].end), (0.0, 1.0));
    }

    #[test]
    fn active_word_tracks_hold_until_next_start() {
        let words = [word("a", 0.0, 0.5), word("b", 1.0, 1.5)];
        assert_eq!(active_word(&words, 2.0, 0.7), 0);
        assert_eq!(active_word(&words, 2.0, 1.2), 1);
        assert_eq!(active_word(&words, 2.0, 1.95), usize::MAX);
    }
}
