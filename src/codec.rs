#[cfg(all(not(target_arch = "wasm32"), feature = "mimi"))]
mod mimi;
#[cfg(not(target_arch = "wasm32"))]
mod speech;

#[cfg(not(target_arch = "wasm32"))]
use crate::audio::Plan;
use crate::{
    AnyResult,
    audio::{Audio, preview_window},
    edit::Cut,
};
use serde::{Deserialize, Serialize};
#[cfg(not(target_arch = "wasm32"))]
use sha2::{Digest, Sha256};
#[cfg(not(target_arch = "wasm32"))]
use std::{
    ffi::OsStr,
    fs::{self, File},
    io::{BufReader, Read},
    path::{Path, PathBuf},
    sync::{Arc, mpsc},
    time::Instant,
};
use std::{fmt, ops::Range};

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Codec {
    #[default]
    Crossfade,
    #[cfg(not(target_arch = "wasm32"))]
    Mimi,
    #[cfg(not(target_arch = "wasm32"))]
    SpeechTokenizer,
}

impl fmt::Display for Codec {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Crossfade => "Crossfade",
            #[cfg(not(target_arch = "wasm32"))]
            Self::Mimi => "Mimi",
            #[cfg(not(target_arch = "wasm32"))]
            Self::SpeechTokenizer => "SpeechTokenizer",
        })
    }
}

impl Codec {
    pub fn load(self) -> AnyResult<Box<dyn SpeechCodec>> {
        match self {
            #[cfg(not(target_arch = "wasm32"))]
            Self::Mimi => {
                #[cfg(feature = "mimi")]
                return Ok(Box::new(mimi::Mimi::load(&env_path("MIMI_MODEL")?)?));
                #[cfg(not(feature = "mimi"))]
                Err(
                    "Build with --features mimi and set MIMI_MODEL to kyutai/mimi model.safetensors"
                        .into(),
                )
            }
            #[cfg(not(target_arch = "wasm32"))]
            Self::SpeechTokenizer => Ok(Box::new(speech::SpeechTokenizer::load(
                &env_path("SPEECHTOKENIZER_CONFIG")?,
                &env_path("SPEECHTOKENIZER_MODEL")?,
            )?)),
            Self::Crossfade => Err("Crossfade does not use tokens".into()),
        }
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub fn available(self) -> bool {
        match self {
            Self::Crossfade => true,
            Self::Mimi => cfg!(feature = "mimi") && std::env::var_os("MIMI_MODEL").is_some(),
            Self::SpeechTokenizer => ["SPEECHTOKENIZER_CONFIG", "SPEECHTOKENIZER_MODEL"]
                .iter()
                .all(|key| std::env::var_os(key).is_some()),
        }
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn demo_cache(self, spec: Spec) -> Option<TokenTrack> {
        let (data, checkpoints) = match self {
            Self::Mimi => (
                include_str!("../samples/demo-mimi-tokens.json"),
                &[(
                    "MIMI_MODEL",
                    "bac7e85083dcded655d24eaadde7e6eea34c0da1b35fa2d284e641bd2b942a5e",
                )][..],
            ),
            Self::SpeechTokenizer => (
                include_str!("../samples/demo-speechtokenizer-tokens.json"),
                &[
                    (
                        "SPEECHTOKENIZER_CONFIG",
                        "ea343ad69ca7e70c8febf8fc4cda683b1c4b1c36709e5e577936ffb05d62e6eb",
                    ),
                    (
                        "SPEECHTOKENIZER_MODEL",
                        "d04593b6c9a4b475f91ca481141a6ef5b23e6ac112f347dd2b2717f193c1c728",
                    ),
                ][..],
            ),
            Self::Crossfade => return None,
        };
        if checkpoints
            .iter()
            .any(|(key, expected)| checksum(key).as_deref() != Some(expected))
        {
            return None;
        }
        let tokens: TokenTrack = serde_json::from_str(data).ok()?;
        tokens.validate(spec).ok()?;
        Some(tokens)
    }
}

#[cfg(not(target_arch = "wasm32"))]
fn checksum(key: &str) -> Option<String> {
    let mut f = BufReader::new(File::open(env_path(key).ok()?).ok()?);
    let mut digest = Sha256::new();
    let mut block = [0; 16 * 1024];
    loop {
        let n = f.read(&mut block).ok()?;
        if n == 0 {
            return Some(format!("{:x}", digest.finalize()));
        }
        digest.update(&block[..n]);
    }
}

#[cfg(not(target_arch = "wasm32"))]
fn env_path(key: &str) -> AnyResult<PathBuf> {
    std::env::var_os(key)
        .map(PathBuf::from)
        .ok_or_else(|| format!("Set {key} first").into())
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct Spec {
    pub sample_rate: u32,
    pub hop: usize,
    pub codebooks: usize,
    pub vocabulary: u32,
}

impl Spec {
    pub fn fps(self) -> f64 {
        f64::from(self.sample_rate) / self.hop as f64
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub fn bitrate(self) -> f64 {
        self.fps() * self.codebooks as f64 * (self.vocabulary - 1).ilog2().saturating_add(1) as f64
    }
}

pub trait SpeechCodec {
    #[cfg(not(target_arch = "wasm32"))]
    fn spec(&self) -> Spec;
    #[cfg(not(target_arch = "wasm32"))]
    fn encode(&mut self, audio: &Audio) -> AnyResult<TokenTrack>;
    fn decode(&mut self, track: &TokenTrack) -> AnyResult<Audio>;
}

#[derive(Debug, Deserialize, Serialize)]
pub struct TokenTrack {
    pub spec: Spec,
    pub samples: usize,
    pub frames: Vec<Vec<u32>>,
}

impl TokenTrack {
    pub fn new(spec: Spec, samples: usize, frames: Vec<Vec<u32>>) -> AnyResult<Self> {
        let track = Self {
            spec,
            samples,
            frames,
        };
        track.validate(spec)?;
        Ok(track)
    }

    pub fn validate(&self, spec: Spec) -> AnyResult<()> {
        if self.spec != spec
            || spec.hop == 0
            || spec.sample_rate == 0
            || spec.codebooks == 0
            || spec.vocabulary < 2
            || self.frames.len() != self.samples.div_ceil(spec.hop)
            || self.frames.iter().any(|row| {
                row.len() != spec.codebooks || row.iter().any(|&id| id >= spec.vocabulary)
            })
        {
            return Err("Token frame count, dimensions, or IDs do not match this codec".into());
        }
        Ok(())
    }

    fn sample_boundary(&self, frame: usize) -> usize {
        frame.saturating_mul(self.spec.hop).min(self.samples)
    }

    pub fn time(&self, boundary: usize) -> f64 {
        self.sample_boundary(boundary) as f64 / f64::from(self.spec.sample_rate)
    }

    pub fn range(&self, cut: Cut) -> Range<usize> {
        if self.frames.is_empty()
            || !cut.start.is_finite()
            || !cut.end.is_finite()
            || cut.end <= cut.start.max(0.0)
            || cut.start >= self.time(self.frames.len())
        {
            return 0..0;
        }
        let at = |t: f64| (t * self.spec.fps()).round() as usize;
        let len = self.frames.len();
        let a = at(cut.start).min(len);
        let b = if cut.end >= self.time(len) {
            len
        } else {
            at(cut.end).min(len)
        };
        if a < b {
            a..b
        } else {
            let frame =
                (((cut.start + cut.end) / 2.0 * self.spec.fps()).floor() as usize).min(len - 1);
            frame..frame + 1
        }
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub fn edit(&self, cuts: &[Cut]) -> TokenEdit {
        let mut removed: Vec<_> = cuts
            .iter()
            .map(|&cut| self.range(cut))
            .filter(|range| !range.is_empty())
            .collect();
        removed.sort_unstable_by_key(|r| r.start);
        let mut end = 0;
        let mut keeps = Vec::new();
        let mut append = |start, end| {
            if start < end {
                keeps.push(start..end)
            }
        };
        for cut in removed {
            append(end, cut.start);
            end = end.max(cut.end);
        }
        append(end, self.frames.len());
        let mut output = 0;
        let mut spans = Vec::new();
        let mut frames = Vec::new();
        let mut seams = Vec::new();
        for range in keeps {
            let from = self.sample_boundary(range.start);
            let to = self.sample_boundary(range.end);
            if output > 0 {
                seams.push(output as f64 / f64::from(self.spec.sample_rate));
            }
            spans.push(Span { from, to, output });
            output += to - from;
            frames.extend_from_slice(&self.frames[range]);
        }
        TokenEdit {
            track: TokenTrack {
                spec: self.spec,
                samples: output,
                frames,
            },
            spans,
            seams,
        }
    }
}

struct Span {
    from: usize,
    to: usize,
    output: usize,
}

#[cfg(not(target_arch = "wasm32"))]
pub struct TokenEdit {
    pub track: TokenTrack,
    spans: Vec<Span>,
    seams: Vec<f64>,
}

#[cfg(not(target_arch = "wasm32"))]
impl TokenEdit {
    pub fn decode(self, codec: &mut dyn SpeechCodec) -> AnyResult<DecodedTake> {
        let audio = if self.track.frames.is_empty() {
            Audio::mono(Vec::new(), self.track.spec.sample_rate)
        } else {
            codec.decode(&self.track)?
        };
        Ok(DecodedTake {
            audio,
            spans: self.spans,
        })
    }
}

pub struct DecodedTake {
    pub audio: Audio,
    spans: Vec<Span>,
}

#[cfg(not(target_arch = "wasm32"))]
pub struct Job {
    pub revision: u64,
    pub codec: Codec,
    pub cuts: Vec<Cut>,
}

#[cfg(not(target_arch = "wasm32"))]
pub enum ResultEvent {
    Track(Arc<TokenTrack>),
    Ready(Arc<DecodedTake>),
    Error(String),
}

#[cfg(not(target_arch = "wasm32"))]
pub struct Worker {
    pub jobs: mpsc::Sender<Job>,
    pub results: mpsc::Receiver<(u64, ResultEvent)>,
}

#[cfg(not(target_arch = "wasm32"))]
impl Worker {
    pub fn start(audio: Arc<Audio>, bundled: bool, ctx: eframe::egui::Context) -> Self {
        let (jobs, requests) = mpsc::channel::<Job>();
        let (publish, results) = mpsc::channel();
        std::thread::spawn(move || {
            let mut codec = None;
            while let Ok(job) = requests.recv() {
                let job = requests.try_iter().last().unwrap_or(job);
                if job.codec == Codec::Crossfade {
                    codec = None;
                    continue;
                }
                let send = |event| {
                    let _ = publish.send((job.revision, event));
                    ctx.request_repaint();
                };
                let result = (|| -> AnyResult<()> {
                    if !matches!(&codec, Some((name, _, _)) if *name == job.codec) {
                        codec = None;
                        let mut model = job.codec.load()?;
                        let cached = bundled
                            .then(|| job.codec.demo_cache(model.spec()))
                            .flatten();
                        let tokens = Arc::new(match cached {
                            Some(tokens) => tokens,
                            None => model.encode(&audio)?,
                        });
                        codec = Some((job.codec, model, tokens));
                    }
                    let (_, model, tokens) = codec.as_mut().unwrap();
                    send(ResultEvent::Track(tokens.clone()));
                    let take = tokens.edit(&job.cuts).decode(model.as_mut())?;
                    send(ResultEvent::Ready(Arc::new(take)));
                    Ok(())
                })();
                if let Err(error) = result {
                    send(ResultEvent::Error(error.to_string()));
                }
            }
        });
        Self { jobs, results }
    }
}

impl DecodedTake {
    pub fn preview(&self, time: f64) -> (f64, f64) {
        let rate = f64::from(self.audio.rate);
        let source = (time * rate).round() as usize;
        let Some(last) = self.spans.last() else {
            return (0.0, 0.0);
        };
        let len = self
            .audio
            .frames
            .len()
            .min(last.output + last.to - last.from);
        let center = self
            .spans
            .get(self.spans.partition_point(|s| s.to <= source))
            .map_or(len, |s| s.output + source.saturating_sub(s.from))
            .min(len);
        let window = preview_window(center, self.audio.rate);
        let span = &self.spans[self.spans.partition_point(|s| s.output <= window.start) - 1];
        (
            (span.from + window.start - span.output) as f64 / rate,
            window.len() as f64 / rate,
        )
    }

    pub fn locate(&self, source_seconds: f64) -> Option<(f64, [f32; 2])> {
        let rate = f64::from(self.audio.rate);
        let source = source_seconds * rate;
        let span = self
            .spans
            .get(self.spans.partition_point(|s| s.to as f64 <= source))?;
        let source = source.max(span.from as f64);
        let output = source - span.from as f64 + span.output as f64;
        let a = self.audio.frames.get(output as usize)?[0];
        let b = self
            .audio
            .frames
            .get(output as usize + 1)
            .map_or(a, |frame| frame[0]);
        let sample = a + (b - a) * output.fract() as f32;
        Some((source / rate, [sample; 2]))
    }
}

#[cfg(not(target_arch = "wasm32"))]
pub fn benchmark(name: &OsStr, input: &Path, edits: &Path, output: &Path) -> AnyResult<()> {
    let kind = match name.to_str() {
        Some("mimi") => Codec::Mimi,
        Some("speechtokenizer") => Codec::SpeechTokenizer,
        _ => return Err("Codec must be mimi or speechtokenizer".into()),
    };
    let audio = Audio::read_wav(input)?;
    let cuts = serde_json::from_reader::<_, Vec<Cut>>(File::open(edits)?)?;
    fs::create_dir(output)?;
    let started = Instant::now();
    let mut codec = kind.load()?;
    let load = started.elapsed().as_secs_f64();
    let spec = codec.spec();
    let started = Instant::now();
    let tokens = codec.encode(&audio)?;
    let encode = started.elapsed().as_secs_f64();
    let started = Instant::now();
    let reconstruction = tokens.edit(&[]).decode(codec.as_mut())?;
    let decode = started.elapsed().as_secs_f64();
    let edit = tokens.edit(&cuts);
    let kept = edit.track.frames.len();
    let seams = edit.seams.clone();
    let started = Instant::now();
    let edited = edit.decode(codec.as_mut())?;
    let decode_edited = started.elapsed().as_secs_f64();
    let report = serde_json::json!({
        "codec": kind, "spec": spec, "fps": spec.fps(), "payload_bps": spec.bitrate(),
        "source_seconds": audio.duration(), "original_frames": tokens.frames.len(),
        "kept_frames": kept, "edited_seconds": edited.audio.duration(), "seam_seconds": seams,
        "snapped_cuts": cuts.iter().map(|c| {
            let r = tokens.range(*c); [tokens.time(r.start), tokens.time(r.end)]
        }).collect::<Vec<_>>(),
        "load_seconds": load, "encode_seconds": encode,
        "decode_seconds": decode, "decode_edited_seconds": decode_edited
    });
    for (name, take) in [
        ("reconstructed.wav", reconstruction),
        ("edited.wav", edited),
    ] {
        Plan(vec![]).write(&take.audio, File::create_new(output.join(name))?)?;
    }
    serde_json::to_writer(File::create_new(output.join("tokens.json"))?, &tokens)?;
    serde_json::to_writer_pretty(File::create_new(output.join("stats.json"))?, &report)?;
    println!("{}", serde_json::to_string_pretty(&report)?);
    Ok(())
}

#[cfg(all(test, not(target_arch = "wasm32")))]
mod tests {
    use super::*;

    fn track() -> TokenTrack {
        TokenTrack::new(
            Spec {
                sample_rate: 100,
                hop: 10,
                codebooks: 2,
                vocabulary: 8,
            },
            56,
            (0..6).map(|i| vec![i, 7]).collect(),
        )
        .unwrap()
    }

    #[test]
    fn snaps_and_splices_whole_frames_and_preserves_partial_tail() {
        let source = track();
        let edit = source.edit(&[
            Cut {
                start: 0.11,
                end: 0.29,
            },
            Cut {
                start: 0.26,
                end: 0.42,
            },
        ]);
        assert_eq!(edit.track.frames, [vec![0, 7], vec![4, 7], vec![5, 7]]);
        assert_eq!(edit.track.samples, 26);
        assert_eq!(edit.seams, [0.1]);
        assert_eq!(
            source.range(Cut {
                start: 0.51,
                end: 0.56
            }),
            5..6
        );
        assert_eq!(
            source.range(Cut {
                start: 0.16,
                end: 0.17
            }),
            1..2
        );
    }

    #[test]
    fn decoded_timeline_jumps_from_inside_a_cut_to_spliced_pcm() {
        let edit = track().edit(&[Cut {
            start: 0.1,
            end: 0.4,
        }]);
        let take = DecodedTake {
            audio: Audio::mono((0..26).map(|i| i as f32).collect(), 100),
            spans: edit.spans,
        };
        assert_eq!(take.locate(0.05), Some((0.05, [5.0; 2])));
        assert_eq!(take.locate(0.25), Some((0.4, [10.0; 2])));
        assert_eq!(take.locate(0.56), None);
        assert_eq!(take.preview(0.25), (0.0, 0.10));
        assert_eq!(take.preview(0.45), (0.0, 0.15));
    }
}
