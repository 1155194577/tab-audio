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

#[derive(Clone, Copy, Debug)]
pub struct RenderSize {
    pub width: u32,
    pub height: u32,
}

pub const LANDSCAPE: RenderSize = RenderSize {
    width: 1280,
    height: 720,
};
pub const PORTRAIT: RenderSize = RenderSize {
    width: 1080,
    height: 1920,
};
pub const FPS: u32 = 30;

#[derive(Clone, Debug, serde::Deserialize, serde::Serialize)]
pub struct Scene {
    pub start: f64,
    pub end: f64,
    /// Optional printf-style pattern of P6 PPM background frames, such as
    /// `out/f%03d.ppm`, cover-cropped to the output size.
    #[serde(default)]
    pub background: Option<String>,
    /// Frame rate of the background sequence; output frames sample it by time.
    #[serde(default = "default_background_fps")]
    pub background_fps: f64,
    /// Keywords shown as a large card while the scene plays.
    #[serde(default)]
    pub on_screen: Vec<String>,
}

fn default_background_fps() -> f64 {
    30.0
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
                background: None,
                background_fps: 30.0,
                on_screen: Vec::new(),
            });
            start = pair[1].start;
        }
    }
    scenes.push(Scene {
        start,
        end: duration,
        background: None,
        background_fps: 30.0,
        on_screen: Vec::new(),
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

pub fn font_file() -> Option<std::path::PathBuf> {
    if let Some(font) = std::env::var_os("TAB_AUDIO_FONT") {
        let path = std::path::PathBuf::from(font);
        return path.is_file().then_some(path);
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

pub(crate) fn drawtext_options(text: &str, font: &Path) -> String {
    fn escape(value: &str, special: &str) -> String {
        let mut escaped = String::new();
        for ch in value.chars() {
            if special.contains(ch) {
                escaped.push('\\');
            }
            escaped.push(ch);
        }
        escaped
    }
    let option = |value: &str| escape(&escape(value, "\\': \t\r\n"), "\\'[],; \t\r\n");
    format!(
        "drawtext=fontfile={}:text={}:expansion=none",
        option(&font.to_string_lossy()),
        option(text)
    )
}

fn frame_at_or_after(time: f64) -> u64 {
    let frame = (time * f64::from(FPS)) as u64;
    frame.saturating_add(u64::from(frame as f64 / f64::from(FPS) < time))
}

fn enable_frames(start: f64, end: f64) -> String {
    let start = frame_at_or_after(start);
    let end = frame_at_or_after(end);
    format!("enable='gte(n,{start})*lt(n,{end})'")
}

fn drawtext_word(text: &str, start: f64, end: f64, font: &Path) -> String {
    format!(
        "{}:fontsize=120:fontcolor=0xf3eef7:borderw=4:\
         bordercolor=black@0.5:x=(w-text_w)/2:y=0.42*(h-text_h):{}",
        drawtext_options(text, font),
        enable_frames(start, end)
    )
}

/// Vertical platforms reserve the top ~12-15% of the frame for their own UI;
/// landscape feeds have no app chrome. Scene titles sit just below the band.
fn title_y(size: RenderSize) -> &'static str {
    if size.height > size.width {
        "0.16*h"
    } else {
        "0.10*h"
    }
}

/// Delivery loudness: -14 LUFS integrated, -1.0 dBTP true peak, the target
/// every social platform normalizes to.
const LOUDNORM: &str = "loudnorm=I=-14:TP=-1.0:LRA=11";

/// Measured input values from a loudnorm first pass, applied on the second
/// pass with `linear=true` so the target is hit exactly.
#[derive(Default, Clone, Copy)]
struct LoudnessMeasure {
    input_i: f64,
    input_tp: f64,
    input_lra: f64,
    input_thresh: f64,
    target_offset: f64,
}

fn parse_loudnorm_json(stderr: &str) -> Option<LoudnessMeasure> {
    let json = stderr.rfind('{')?;
    let end = stderr[json..].find('}')? + json;
    let value: serde_json::Value = serde_json::from_str(&stderr[json..=end]).ok()?;
    let num = |key: &str| {
        value
            .get(key)?
            .as_str()?
            .parse::<f64>()
            .ok()
            .filter(|n| n.is_finite())
    };
    Some(LoudnessMeasure {
        input_i: num("input_i")?,
        input_tp: num("input_tp")?,
        input_lra: num("input_lra")?,
        input_thresh: num("input_thresh")?,
        target_offset: num("target_offset")?,
    })
}

/// First loudnorm pass: run the exact mix chain audio-only and read the
/// measured values loudnorm prints. Falls back to single-pass on failure.
fn measure_loudness(wav: &Path, bgm: Option<&Path>) -> Option<LoudnessMeasure> {
    let mix = if bgm.is_some() {
        "[1:a]volume=0.15[bg];[0:a][bg]amix=inputs=2:duration=first,LOUDNORM:print_format=json"
    } else {
        "[0:a]LOUDNORM:print_format=json"
    };
    let filter = mix.replace("LOUDNORM", LOUDNORM);
    let ffmpeg = std::env::var_os("FFMPEG_BIN").unwrap_or_else(|| "ffmpeg".into());
    let mut command = Command::new(ffmpeg);
    let bgm_paths: Vec<String> = bgm
        .iter()
        .map(|path| path.to_string_lossy().into_owned())
        .collect();
    command
        .args(["-hide_banner", "-nostats", "-i"])
        .arg(wav)
        .args(bgm_paths.iter().flat_map(|path| ["-i", path.as_str()]))
        .args(["-filter_complex", &filter, "-f", "null", "-"])
        .stderr(Stdio::piped())
        .stdout(Stdio::null());
    let mut child = command.spawn().ok()?;
    let mut stderr = child.stderr.take()?;
    let mut output = String::new();
    let _ = std::io::Read::read_to_string(&mut stderr, &mut output);
    let _ = child.wait();
    parse_loudnorm_json(&output)
}

fn loudnorm_filter(measure: Option<LoudnessMeasure>) -> String {
    match measure {
        Some(m) => format!(
            "{LOUDNORM}:measured_I={:.2}:measured_TP={:.2}:measured_LRA={:.2}:measured_thresh={:.2}:offset={:.2}:linear=true",
            m.input_i, m.input_tp, m.input_lra, m.input_thresh, m.target_offset
        ),
        None => LOUDNORM.to_owned(),
    }
}

fn drawtext_on_screen(scene: &Scene, font: &Path, title_y: &str) -> Option<String> {
    let text = scene.on_screen.join("  \u{b7}  ");
    if text.is_empty() {
        return None;
    }
    Some(format!(
        "{}:fontsize=90:fontcolor=0xd0bcff:borderw=4:\
         bordercolor=black@0.5:x=(w-text_w)/2:y={}:{}",
        drawtext_options(&text, font),
        title_y,
        enable_frames(scene.start, scene.end)
    ))
}

fn has_drawtext(ffmpeg: &std::ffi::OsStr) -> bool {
    Command::new(ffmpeg)
        .args(["-hide_banner", "-filters"])
        .output()
        .map(|output| {
            String::from_utf8_lossy(&output.stdout)
                .lines()
                .any(|line| line.split_whitespace().nth(1) == Some("drawtext"))
        })
        .unwrap_or(false)
}

/// Render `wav` with `words` and `scenes` into an mp4 at `output`.
pub fn render(
    wav: &Path,
    words: &[Word],
    scenes: &[Scene],
    size: RenderSize,
    bgm: Option<&Path>,
    output: &Path,
) -> crate::AnyResult<()> {
    let duration = crate::audio::Audio::read_wav(wav)?.duration();
    let first = words.first().ok_or("transcript has no words")?;
    if !(first.start >= 0.0 && words.last().is_some_and(|w| w.end <= duration + 1.0)) {
        return Err("transcript does not match the audio duration".into());
    }
    let ffmpeg = std::env::var_os("FFMPEG_BIN").unwrap_or_else(|| "ffmpeg".into());
    let font = if has_drawtext(&ffmpeg) {
        let font = font_file();
        if font.is_none() {
            eprintln!(
                "warning: no caption font found; rendering without captions (set TAB_AUDIO_FONT)"
            );
        }
        font
    } else {
        eprintln!("warning: this ffmpeg has no drawtext filter; rendering without captions");
        None
    };
    let frames = frame_at_or_after(duration);

    let mut filters: Vec<String> = Vec::new();
    let title_y = title_y(size);
    if let Some(font) = &font {
        for scene in scenes {
            if let Some(card) = drawtext_on_screen(scene, font, title_y) {
                filters.push(card);
            }
        }
        for (i, word) in words.iter().enumerate() {
            filters.push(drawtext_word(
                &word.text,
                word.start,
                word_end(words, i, duration),
                font,
            ));
        }
    }
    let mut filter_complex = if filters.is_empty() {
        "[0:v]null[v]".to_owned()
    } else {
        format!("[0:v]{}[v]", filters.join(","))
    };
    let audio_map = "[a]";
    let loudnorm = loudnorm_filter(measure_loudness(wav, bgm));
    let audio_format = "aformat=sample_rates=48000:channel_layouts=mono|stereo";
    if bgm.is_some() {
        filter_complex.push_str(&format!(
            ";[2:a]volume=0.15[bg];[1:a][bg]amix=inputs=2:duration=first[amix];[amix]{loudnorm},{audio_format}[a]"
        ));
    } else {
        filter_complex.push_str(&format!(";[1:a]{loudnorm},{audio_format}[a]"));
    }

    let bgm_paths: Vec<String> = bgm
        .iter()
        .map(|path| path.to_string_lossy().into_owned())
        .collect();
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
            &format!("{}x{}", size.width, size.height),
            "-r",
            &FPS.to_string(),
            "-i",
            "pipe:0",
            "-i",
        ])
        .arg(wav)
        .args(bgm_paths.iter().flat_map(|path| ["-i", path.as_str()]))
        .args([
            "-filter_complex",
            &filter_complex,
            "-map",
            "[v]",
            "-map",
            audio_map,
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

    let mut frame = vec![0u8; (size.width * size.height * 3) as usize];
    let mut cache = None;
    let written = (|| -> crate::AnyResult<()> {
        for f in 0..frames {
            let t = f as f64 / FPS as f64;
            let scene = scenes.partition_point(|s| s.start <= t).saturating_sub(1);
            let background = match scenes.get(scene).and_then(|s| s.background.as_deref()) {
                Some(pattern) => {
                    let index = background_index(&scenes[scene], t);
                    Some(load_background(pattern, index, size, &mut cache)?)
                }
                None => None,
            };
            paint_frame(&mut frame, size, words, scenes, duration, t, background);
            stdin
                .write_all(&frame)
                .map_err(|e| format!("cannot pipe frames to ffmpeg: {e}"))?;
        }
        Ok(())
    })();
    drop(stdin);
    let mut stderr = String::new();
    if let Some(mut pipe) = child.stderr.take() {
        let _ = std::io::Read::read_to_string(&mut pipe, &mut stderr);
    }
    let result = child.wait()?;
    if !result.success() {
        return Err(format!("ffmpeg failed: {}", stderr.trim()).into());
    }
    written?;
    Ok(())
}

fn background_index(scene: &Scene, t: f64) -> u64 {
    let local = (t - scene.start).max(0.0);
    (local * scene.background_fps).floor() as u64
}

/// Load background frame `index` of a P6 PPM pattern, cover-cropped to the
/// output size. Missing high indices fall back to the last existing frame.
fn load_background<'a, 'p>(
    pattern: &'p str,
    index: u64,
    size: RenderSize,
    cache: &'a mut Option<(&'p str, u64, Vec<u8>)>,
) -> crate::AnyResult<&'a [u8]> {
    if !cache
        .as_ref()
        .is_some_and(|(cached_pattern, cached_index, _)| {
            *cached_pattern == pattern && *cached_index == index
        })
    {
        let mut candidate = index;
        let path = loop {
            let path =
                std::path::PathBuf::from(pattern.replace("%03d", &format!("{candidate:03}")));
            if path.is_file() {
                break path;
            }
            if candidate == 0 {
                return Err(format!("no background frame found for pattern {pattern}").into());
            }
            candidate -= 1;
        };
        let (width, height, data) = read_ppm(&path)?;
        *cache = Some((pattern, index, cover_crop(size, width, height, &data)));
    }
    Ok(&cache.as_ref().unwrap().2)
}

/// Parse a binary P6 PPM into (width, height, RGB bytes).
fn read_ppm(path: &Path) -> crate::AnyResult<(u32, u32, Vec<u8>)> {
    let data = std::fs::read(path)?;
    let err = || format!("{} is not a binary P6 PPM", path.display());
    if data.len() < 2 || &data[..2] != b"P6" {
        return Err(err().into());
    }
    let mut fields = [0u32; 3];
    let mut field = 0;
    let mut pos = 2;
    while field < 3 {
        while pos < data.len() && (data[pos] as char).is_ascii_whitespace() {
            pos += 1;
        }
        if pos < data.len() && data[pos] == b'#' {
            while pos < data.len() && data[pos] != b'\n' {
                pos += 1;
            }
            continue;
        }
        let start = pos;
        while pos < data.len() && data[pos].is_ascii_digit() {
            pos += 1;
        }
        if start == pos {
            return Err(err().into());
        }
        fields[field] = std::str::from_utf8(&data[start..pos])
            .ok()
            .and_then(|s| s.parse().ok())
            .ok_or_else(err)?;
        field += 1;
    }
    if pos >= data.len() || data[pos] != b'\n' {
        return Err(err().into());
    }
    pos += 1;
    let (width, height, maxval) = (fields[0], fields[1], fields[2]);
    if width == 0 || height == 0 || maxval == 0 || maxval > 255 {
        return Err(err().into());
    }
    let pixels = width as usize * height as usize * 3;
    if data.len() < pos + pixels {
        return Err(err().into());
    }
    let mut rgb = data[pos..pos + pixels].to_vec();
    if maxval != 255 {
        for byte in &mut rgb {
            *byte = (*byte as u32 * 255 / maxval) as u8;
        }
    }
    Ok((width, height, rgb))
}

/// Scale an image to cover the output size, keeping aspect, and center-crop.
fn cover_crop(size: RenderSize, width: u32, height: u32, data: &[u8]) -> Vec<u8> {
    let mut out = vec![0u8; (size.width * size.height * 3) as usize];
    if width == 0 || height == 0 {
        return out;
    }
    let scale = (size.width as f64 / width as f64).max(size.height as f64 / height as f64);
    let shown_w = (width as f64 * scale) as u32;
    let shown_h = (height as f64 * scale) as u32;
    let off_x = shown_w.saturating_sub(size.width) / 2;
    let off_y = shown_h.saturating_sub(size.height) / 2;
    for y in 0..size.height {
        let sy = (y + off_y.min(shown_h.saturating_sub(1))) as f64 / scale;
        let sy = (sy as u32).min(height - 1) as usize;
        for x in 0..size.width {
            let sx = (x + off_x.min(shown_w.saturating_sub(1))) as f64 / scale;
            let sx = (sx as u32).min(width - 1) as usize;
            let src = (sy * width as usize + sx) * 3;
            let dst = ((y * size.width + x) * 3) as usize;
            out[dst..dst + 3].copy_from_slice(&data[src..src + 3]);
        }
    }
    out
}

fn word_end(words: &[Word], index: usize, duration: f64) -> f64 {
    words
        .get(index + 1)
        .map_or(duration.min(words[index].end + 0.4), |next| next.start)
}

fn active_word(words: &[Word], duration: f64, t: f64) -> usize {
    if let Some(current) = words.partition_point(|w| w.start <= t).checked_sub(1)
        && t < word_end(words, current, duration)
    {
        return current;
    }
    usize::MAX
}

fn paint_frame(
    frame: &mut [u8],
    size: RenderSize,
    words: &[Word],
    scenes: &[Scene],
    duration: f64,
    t: f64,
    background: Option<&[u8]>,
) {
    let scene_index = scenes.partition_point(|s| s.start <= t).saturating_sub(1);
    match background {
        Some(pixels) if pixels.len() == (size.width * size.height * 3) as usize => {
            frame.copy_from_slice(pixels);
        }
        _ => {
            let palette = &PALETTES[scene_index % PALETTES.len()];
            for y in 0..size.height {
                let k = y as f64 / size.height as f64;
                let (r, g, b) = (
                    lerp(palette.top.0, palette.bottom.0, k),
                    lerp(palette.top.1, palette.bottom.1, k),
                    lerp(palette.top.2, palette.bottom.2, k),
                );
                for x in 0..size.width {
                    let i = ((y * size.width + x) * 3) as usize;
                    frame[i] = r;
                    frame[i + 1] = g;
                    frame[i + 2] = b;
                }
            }
        }
    }

    let active = active_word(words, duration, t);
    let margin = (size.width as f64 * 0.05).max(24.0);
    let scale = (size.width as f64 - 2.0 * margin) / duration;
    let band_top = size.height as f64 * 0.66;
    let band_bottom = size.height as f64 * 0.90;
    if background.is_some() {
        darken_rect(
            frame,
            size,
            0.0,
            band_top - 12.0,
            size.width as f64,
            band_bottom - band_top + 24.0,
            0.55,
        );
    }
    let rows = scenes.len().max(1);
    let row_gap = 6.0;
    let row_height =
        ((band_bottom - band_top - row_gap * (rows - 1) as f64) / rows as f64).clamp(6.0, 26.0);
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
                size,
                x0 - glow,
                y - glow,
                (x1 - x0) + 2.0 * glow,
                row_height + 2.0 * glow,
                color,
            );
        }
    }

    let progress = t / duration * size.width as f64;
    fill_rect(
        frame,
        size,
        0.0,
        (size.height - 6) as f64,
        progress,
        6.0,
        (208, 188, 255),
    );
}

fn fill_rect(
    frame: &mut [u8],
    size: RenderSize,
    x0: f64,
    y0: f64,
    width: f64,
    height: f64,
    color: (u8, u8, u8),
) {
    let x0 = x0.max(0.0);
    let y0 = y0.max(0.0);
    let x1 = (x0 + width).min(size.width as f64);
    let y1 = (y0 + height).min(size.height as f64);
    for y in y0 as u32..y1 as u32 {
        for x in x0 as u32..x1 as u32 {
            let i = ((y * size.width + x) * 3) as usize;
            frame[i] = color.0;
            frame[i + 1] = color.1;
            frame[i + 2] = color.2;
        }
    }
}

fn darken_rect(
    frame: &mut [u8],
    size: RenderSize,
    x0: f64,
    y0: f64,
    width: f64,
    height: f64,
    amount: f64,
) {
    let x0 = x0.max(0.0);
    let y0 = y0.max(0.0);
    let x1 = (x0 + width).min(size.width as f64);
    let y1 = (y0 + height).min(size.height as f64);
    let keep = 1.0 - amount.clamp(0.0, 1.0);
    for y in y0 as u32..y1 as u32 {
        for x in x0 as u32..x1 as u32 {
            let i = ((y * size.width + x) * 3) as usize;
            frame[i] = (frame[i] as f64 * keep) as u8;
            frame[i + 1] = (frame[i + 1] as f64 * keep) as u8;
            frame[i + 2] = (frame[i + 2] as f64 * keep) as u8;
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
    render(wav, &words, &scenes, LANDSCAPE, None, output)
}

#[cfg(all(test, not(target_arch = "wasm32")))]
mod tests {
    use super::*;

    #[test]
    fn parses_loudnorm_measurement_from_stderr() {
        let stderr = "[Parsed_loudnorm_0 @ 0x0]\n{\n\t\"input_i\" : \"-26.25\",\n\t\"input_tp\" : \"-6.35\",\n\t\"input_lra\" : \"1.30\",\n\t\"input_thresh\" : \"-36.67\",\n\t\"output_i\" : \"-15.00\",\n\t\"output_tp\" : \"-1.50\",\n\t\"output_lra\" : \"1.20\",\n\t\"output_thresh\" : \"-25.11\",\n\t\"normalization_type\" : \"dynamic\",\n\t\"target_offset\" : \"2.07\"\n}\n";
        let m = parse_loudnorm_json(stderr).expect("should parse");
        assert_eq!(m.input_i, -26.25);
        assert_eq!(m.input_tp, -6.35);
        assert_eq!(m.input_lra, 1.30);
        assert_eq!(m.input_thresh, -36.67);
        assert_eq!(m.target_offset, 2.07);
        assert!(parse_loudnorm_json("no json here").is_none());
        assert!(parse_loudnorm_json(&stderr.replace("-26.25", "-inf")).is_none());
    }

    #[test]
    fn linear_loudnorm_includes_measured_values() {
        let m = LoudnessMeasure {
            input_i: -26.25,
            input_tp: -6.35,
            input_lra: 1.30,
            input_thresh: -36.67,
            target_offset: 2.07,
        };
        let filter = loudnorm_filter(Some(m));
        assert!(filter.contains("measured_I=-26.25"));
        assert!(filter.contains("linear=true"));
        assert_eq!(loudnorm_filter(None), LOUDNORM);
    }

    #[test]
    fn scene_title_sits_below_the_portrait_ui_band() {
        assert_eq!(title_y(PORTRAIT), "0.16*h");
        assert_eq!(title_y(LANDSCAPE), "0.10*h");
    }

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

    #[test]
    fn caption_and_timeline_switch_at_the_same_frame() {
        let boundary = 31.0 / f64::from(FPS);
        let words = [word("a", 0.2, 1.1), word("b", boundary, 1.5)];
        assert_eq!(active_word(&words, 2.0, 0.0), usize::MAX);
        assert_eq!(active_word(&words, 2.0, 1.0), 0);
        assert_eq!(active_word(&words, 2.0, boundary), 1);
        assert_eq!(
            enable_frames(words[0].start, word_end(&words, 0, 2.0)),
            "enable='gte(n,6)*lt(n,31)'"
        );
        assert_eq!(frame_at_or_after(boundary + 0.0001), 32);
    }

    #[test]
    fn drawtext_escapes_both_parser_layers_and_disables_expansion() {
        let options = drawtext_options(r"C:\x:[a],;' %{pts}", Path::new("my:font.ttf"));
        assert_eq!(
            options,
            r"drawtext=fontfile=my\\:font.ttf:text=C\\:\\\\x\\:\[a\]\,\;\\\'\\\ %{pts}:expansion=none"
        );
    }

    #[test]
    fn renders_mono_audio_with_ffmpeg_when_available() {
        let ffmpeg = std::env::var_os("FFMPEG_BIN").unwrap_or_else(|| "ffmpeg".into());
        match Command::new(ffmpeg).arg("-version").output() {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return,
            result => assert!(result.unwrap().status.success()),
        }

        let dir = std::env::temp_dir().join(format!("tab-audio-render-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let wav = dir.join("silent.wav");
        let mut writer = hound::WavWriter::create(
            &wav,
            hound::WavSpec {
                channels: 1,
                sample_rate: 16000,
                bits_per_sample: 16,
                sample_format: hound::SampleFormat::Int,
            },
        )
        .unwrap();
        for _ in 0..8000 {
            writer.write_sample(0_i16).unwrap();
        }
        writer.finalize().unwrap();

        let words = [word("50%: [test],", 0.0, 0.5)];
        let scenes = plan_scenes(&words, 0.5, 0.4);
        let out = dir.join("silent.mp4");
        let size = RenderSize {
            width: 320,
            height: 240,
        };
        render(&wav, &words, &scenes, size, None, &out).unwrap();
        assert!(std::fs::metadata(&out).unwrap().len() > 0);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn background_index_advances_with_scene_fps() {
        let scene = Scene {
            start: 1.0,
            end: 3.0,
            background: Some("out/f%03d.ppm".into()),
            background_fps: 25.0,
            on_screen: Vec::new(),
        };
        assert_eq!(background_index(&scene, 1.0), 0);
        assert_eq!(background_index(&scene, 1.5), 12);
        assert_eq!(background_index(&scene, 0.5), 0);
    }

    #[test]
    fn reads_p6_ppm_with_comments_and_scales_maxval() {
        let dir = std::env::temp_dir().join(format!("tab-audio-ppm-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("test.ppm");
        std::fs::write(
            &path,
            b"P6\n# a comment\n2 2\n200\n\x00\x00\x00\x00\x00\x00\xc8\xc8\xc8\x19\x19\x19",
        )
        .unwrap();
        let (width, height, data) = read_ppm(&path).unwrap();
        assert_eq!((width, height), (2, 2));
        assert_eq!(&data[6..9], &[255, 255, 255]);
        assert_eq!(&data[9..12], &[31, 31, 31]);
        std::fs::remove_file(&path).ok();
    }

    #[test]
    fn drawtext_text_escapes_filter_metacharacters() {
        let font = Path::new("/tmp/font.ttf");
        assert_eq!(
            drawtext_options("10:30 it's 50%", font),
            r"drawtext=fontfile=/tmp/font.ttf:text=10\\:30\\\ it\\\'s\\\ 50%:expansion=none"
        );
        assert!(drawtext_options(r"back\slash", font).contains(r"text=back\\\\slash:"));
        let filter = drawtext_word("Remember: 10:30", 0.0, 1.0, Path::new("/tmp/font.ttf"));
        assert!(filter.contains(r"text=Remember\\:\\\ 10\\:30:"), "{filter}");
        assert!(filter.contains("fontfile=/tmp/font.ttf:"), "{filter}");
        assert!(filter.contains("expansion=none"), "{filter}");
    }

    #[test]
    fn scene_backgrounds_with_the_same_frame_index_use_their_own_pattern() {
        let dir =
            std::env::temp_dir().join(format!("tab-audio-backgrounds-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("red000.ppm"), b"P6\n1 1\n255\n\xff\x00\x00").unwrap();
        std::fs::write(dir.join("blue000.ppm"), b"P6\n1 1\n255\n\x00\x00\xff").unwrap();
        let red = dir.join("red%03d.ppm");
        let blue = dir.join("blue%03d.ppm");
        let mut cache = None;
        let size = RenderSize {
            width: 1,
            height: 1,
        };
        assert_eq!(
            load_background(red.to_str().unwrap(), 0, size, &mut cache).unwrap(),
            [255, 0, 0]
        );
        assert_eq!(
            load_background(blue.to_str().unwrap(), 0, size, &mut cache).unwrap(),
            [0, 0, 255]
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn cover_crop_fills_output_and_keeps_center() {
        let data = vec![128u8; 100 * 100 * 3];
        let out = cover_crop(LANDSCAPE, 100, 100, &data);
        assert_eq!(out.len(), (LANDSCAPE.width * LANDSCAPE.height * 3) as usize);
        assert!(out.chunks(3).all(|px| px == [128, 128, 128]));
    }
}
