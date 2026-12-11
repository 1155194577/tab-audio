use crate::edit::Cut;
use std::{
    io::{Cursor, Read, Seek},
    ops::Range,
    sync::Arc,
};

pub type Frame = [f32; 2];

pub fn preview_window(end: usize, rate: u32) -> Range<usize> {
    end.saturating_sub(rate as usize + rate as usize / 2)..end
}

pub struct Audio {
    pub frames: Vec<Frame>,
    pub rate: u32,
    pub channels: u16,
}

impl Audio {
    pub fn demo() -> Result<Self, hound::Error> {
        Self::read(Cursor::new(include_bytes!("../samples/demo.wav")))
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub fn read_wav(path: &std::path::Path) -> Result<Self, hound::Error> {
        Self::read(std::fs::File::open(path)?)
    }

    pub fn read(reader: impl Read) -> Result<Self, hound::Error> {
        let mut wav = hound::WavReader::new(reader)?;
        let spec = wav.spec();
        if !matches!(spec.channels, 1 | 2) || spec.sample_rate == 0 {
            return Err(hound::Error::Unsupported);
        }
        let samples: Vec<f32> = match spec.sample_format {
            hound::SampleFormat::Float => wav.samples::<f32>().collect::<Result<_, _>>()?,
            hound::SampleFormat::Int => {
                let scale = (1_u32 << (spec.bits_per_sample - 1)) as f32;
                wav.samples::<i32>()
                    .map(|s| s.map(|n| n as f32 / scale))
                    .collect::<Result<_, _>>()?
            }
        };
        let frames = samples
            .chunks_exact(spec.channels as usize)
            .map(|s| [s[0], *s.last().unwrap()])
            .collect();
        Ok(Self {
            frames,
            rate: spec.sample_rate,
            channels: spec.channels,
        })
    }

    pub fn at(&self, time: f64) -> usize {
        ((time * f64::from(self.rate)).round() as usize).min(self.frames.len())
    }

    pub fn time(&self, frame: usize) -> f64 {
        frame as f64 / f64::from(self.rate)
    }

    pub fn duration(&self) -> f64 {
        self.time(self.frames.len())
    }

    #[cfg(any(test, not(target_arch = "wasm32")))]
    pub fn mono_at(&self, rate: u32) -> Vec<f32> {
        let step = self.rate as f64 / rate as f64;
        let len = (self.frames.len() as f64 / step) as usize;
        if step > 1.0 && len > 0 {
            return self.downsample_mono(step, len);
        }
        (0..len)
            .map(|i| {
                let position = i as f64 * step;
                let frame = self.frames[position as usize];
                let next = self
                    .frames
                    .get(position as usize + 1)
                    .copied()
                    .unwrap_or(frame);
                let mix = position.fract() as f32;
                ((frame[0] + frame[1]) * (1.0 - mix) + (next[0] + next[1]) * mix) * 0.5
            })
            .collect()
    }

    #[cfg(any(test, not(target_arch = "wasm32")))]
    fn downsample_mono(&self, step: f64, len: usize) -> Vec<f32> {
        use std::f64::consts::PI;

        const PHASES: usize = 64;
        let radius = (24.0 * step).ceil().min(1024.0) as isize;
        let cutoff = 0.94 / step;
        let kernels: Vec<Vec<f32>> = (0..PHASES)
            .map(|phase| {
                let frac = phase as f64 / PHASES as f64;
                let kernel: Vec<_> = (1 - radius..=radius)
                    .map(|offset| {
                        let distance = offset as f64 - frac;
                        let window = PI * distance / radius as f64;
                        let x = PI * cutoff * distance;
                        let sinc = if x == 0.0 { 1.0 } else { x.sin() / x };
                        sinc * (0.42 + 0.5 * window.cos() + 0.08 * (2.0 * window).cos())
                    })
                    .collect();
                let sum: f64 = kernel.iter().sum();
                kernel.into_iter().map(|tap| (tap / sum) as f32).collect()
            })
            .collect();
        let mono: Vec<_> = self.frames.iter().map(|[l, r]| (l + r) * 0.5).collect();
        let last = mono.len() as isize - 1;
        (0..len)
            .map(|i| {
                let phase = (i as f64 * step * PHASES as f64).round() as usize;
                let start = (phase / PHASES) as isize + 1 - radius;
                kernels[phase % PHASES]
                    .iter()
                    .enumerate()
                    .map(|(j, tap)| tap * mono[(start + j as isize).clamp(0, last) as usize])
                    .sum()
            })
            .collect()
    }

    #[cfg(any(test, not(target_arch = "wasm32")))]
    pub fn mono(samples: Vec<f32>, rate: u32) -> Self {
        Self {
            frames: samples.into_iter().map(|x| [x; 2]).collect(),
            rate,
            channels: 1,
        }
    }

    pub fn breath_in(&self, gap: Cut, speech_in: impl Fn(Cut) -> bool) -> Option<Cut> {
        if speech_in(gap) {
            return None;
        }
        let start = self.at(gap.start + 0.04);
        let end = self.at(gap.end - 0.04);
        let chunk = (self.rate / 100).max(1) as usize;
        let active: Vec<_> = self
            .frames
            .get(start..end)?
            .chunks(chunk)
            .enumerate()
            .filter_map(|(i, frames)| {
                let rms = rms(frames);
                (rms > 0.004 && rms < 0.06).then_some(i)
            })
            .collect();
        if active.len() < 9 {
            return None;
        }
        Some(Cut {
            start: self.time(start + active[0] * chunk),
            end: self.time((start + (active.last()? + 1) * chunk).min(end)),
        })
    }

    pub fn energy_speech(&self, gap: Cut) -> bool {
        let chunk = (self.rate / 50).max(1) as usize;
        self.frames
            .get(self.at(gap.start + 0.03)..self.at(gap.end - 0.03))
            .is_some_and(|interior| interior.chunks(chunk).any(|frames| rms(frames) > 0.065))
    }
}

fn rms(frames: &[Frame]) -> f32 {
    (frames
        .iter()
        .map(|f| (f[0].powi(2) + f[1].powi(2)) * 0.5)
        .sum::<f32>()
        / frames.len() as f32)
        .sqrt()
}

pub struct Join {
    start: usize,
    end: usize,
    blend: Vec<Frame>,
}

impl Join {
    pub fn make(audio: &Audio, start: usize, end: usize, fade: usize) -> Self {
        let blend = (0..fade)
            .map(|i| {
                let t = (i + 1) as f32 / (fade + 1) as f32;
                let left = audio.frames[start - fade + i];
                let right = audio.frames[end + i];
                [
                    left[0] * (1.0 - t) + right[0] * t,
                    left[1] * (1.0 - t) + right[1] * t,
                ]
            })
            .collect();
        Self { start, end, blend }
    }
}

pub struct Plan(pub Vec<Arc<Join>>);

impl Plan {
    pub fn after_blend(&self, caret: usize) -> usize {
        let i = self.0.partition_point(|join| join.end <= caret);
        self.0[..i]
            .last()
            .map_or(caret, |join| caret.max(join.end + join.blend.len()))
    }

    pub fn preview(&self, audio: &Audio, caret: usize) -> (usize, usize) {
        let mut removed = 0;
        let mut center = caret.min(audio.frames.len());
        for join in &self.0 {
            let resume = join.end + join.blend.len();
            if caret >= resume {
                center -= resume - join.start;
            } else if caret >= join.start {
                center = join.start - removed;
            }
            removed += resume - join.start;
        }
        let window = preview_window(center, audio.rate);
        let mut start = window.start;
        for join in &self.0 {
            if start < join.start {
                break;
            }
            start += join.end + join.blend.len() - join.start;
        }
        (start, window.len())
    }

    fn join_ranges(audio: &Audio, cuts: &[Cut]) -> Vec<(usize, usize, usize)> {
        let mut ranges: Vec<_> = cuts
            .iter()
            .filter(|c| c.start.is_finite() && c.end.is_finite())
            .map(|c| (audio.at(c.start), audio.at(c.end)))
            .filter(|(a, b)| a < b)
            .collect();
        ranges.sort_unstable();
        let mut merged: Vec<(usize, usize)> = Vec::new();
        for (start, end) in ranges {
            if let Some(last) = merged.last_mut()
                && start <= last.1
            {
                last.1 = last.1.max(end);
            } else {
                merged.push((start, end));
            }
        }
        let fade = (audio.rate / 125) as usize;
        merged
            .iter()
            .enumerate()
            .map(|(i, &(start, end))| {
                let prev = i.checked_sub(1).map_or(0, |j| merged[j].1);
                let next = merged.get(i + 1).map_or(audio.frames.len(), |c| c.0);
                let left = if i == 0 { start } else { (start - prev) / 2 };
                let right = if i + 1 == merged.len() {
                    next - end
                } else {
                    (next - end) / 2
                };
                (start, end, fade.min(left).min(right))
            })
            .collect()
    }

    pub fn kept_samples(audio: &Audio, cuts: &[Cut]) -> usize {
        audio.frames.len()
            - Self::join_ranges(audio, cuts)
                .into_iter()
                .map(|(start, end, fade)| end - start + fade)
                .sum::<usize>()
    }

    pub fn build(audio: &Audio, cuts: &[Cut], cached: &[Arc<Join>]) -> Self {
        Self(
            Self::join_ranges(audio, cuts)
                .into_iter()
                .map(|(start, end, n)| {
                    cached
                        .iter()
                        .find(|j| j.start == start && j.end == end && j.blend.len() == n)
                        .cloned()
                        .unwrap_or_else(|| Arc::new(Join::make(audio, start, end, n)))
                })
                .collect(),
        )
    }

    pub fn skip(&self, position: f64) -> f64 {
        let j = self.0.partition_point(|j| (j.end as f64) <= position);
        self.0
            .get(j)
            .filter(|j| position >= j.start as f64)
            .map_or(position, |j| {
                (j.end + j.blend.len()) as f64 + position.fract()
            })
    }

    pub fn sample(&self, audio: &Audio, frame: usize) -> Frame {
        let j = self.0.partition_point(|j| j.start <= frame);
        if let Some(join) = self.0.get(j)
            && let Some(index) = frame.checked_sub(join.start - join.blend.len())
            && let Some(mixed) = join.blend.get(index)
        {
            return *mixed;
        }
        audio.frames.get(frame).copied().unwrap_or([0.0; 2])
    }

    pub fn join_excerpt(&self, audio: &Audio, at: usize) -> Option<(Audio, usize)> {
        let i = self.0.partition_point(|join| join.end <= at);
        let join = self.0.get(i).filter(|join| join.start <= at)?;
        let previous_end = i
            .checked_sub(1)
            .map_or(0, |j| self.0[j].end + self.0[j].blend.len());
        let next_start = self
            .0
            .get(i + 1)
            .map_or(audio.frames.len(), |next| next.start);
        let left = join
            .start
            .saturating_sub(audio.rate as usize)
            .max(previous_end);
        let resume = join.end + join.blend.len();
        let right = (resume + audio.rate as usize).min(next_start);
        let frames = (left..join.start)
            .chain(resume..right)
            .map(|i| self.sample(audio, i))
            .collect();
        Some((
            Audio {
                frames,
                rate: audio.rate,
                channels: audio.channels,
            },
            join.start - left,
        ))
    }

    pub fn write(
        &self,
        audio: &Audio,
        output: impl std::io::Write + Seek,
    ) -> Result<(), hound::Error> {
        let mut writer = hound::WavWriter::new(
            output,
            hound::WavSpec {
                channels: audio.channels,
                sample_rate: audio.rate,
                bits_per_sample: 16,
                sample_format: hound::SampleFormat::Int,
            },
        )?;
        let mut frame = 0;
        while frame < audio.frames.len() {
            frame = self.skip(frame as f64) as usize;
            if frame >= audio.frames.len() {
                break;
            }
            for &sample in &self.sample(audio, frame)[..audio.channels as usize] {
                writer.write_sample((sample.clamp(-1.0, 1.0) * i16::MAX as f32).round() as i16)?;
            }
            frame += 1;
        }
        writer.finalize()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn caret_preview_crosses_cuts_in_edited_time() {
        let audio = Audio::mono(vec![0.0; 8_000], 1_000);
        let plan = Plan::build(
            &audio,
            &[
                Cut {
                    start: 1.0,
                    end: 2.0,
                },
                Cut {
                    start: 2.3,
                    end: 5.0,
                },
            ],
            &[],
        );
        assert_eq!(plan.preview(&audio, 1_500), (0, 1_000));
        assert_eq!(plan.preview(&audio, 2_108), (0, 1_100));
        assert_eq!(plan.preview(&audio, 3_000), (0, 1_292));
        assert_eq!(plan.preview(&audio, 5_508), (292, 1_500));
        assert_eq!(plan.preview(&audio, 8_000), (6_500, 1_500));
        assert_eq!(
            Plan::build(
                &audio,
                &[Cut {
                    start: 0.0,
                    end: 8.0
                }],
                &[]
            )
            .preview(&audio, 300)
            .1,
            0
        );
    }

    #[test]
    fn energy_speech_handles_excerpts_shorter_than_the_trim() {
        for (samples, expected) in [(0, false), (50, false), (60, false), (100, true)] {
            let audio = Audio::mono(vec![0.5; samples], 1000);
            assert_eq!(
                audio.energy_speech(Cut {
                    start: 0.0,
                    end: audio.duration(),
                }),
                expected
            );
        }
    }

    #[test]
    fn downsampling_preserves_passband_and_rejects_aliases() {
        let resample = |hz: f32| {
            let audio = Audio::mono(
                (0..4800)
                    .map(|i| (std::f32::consts::TAU * hz * i as f32 / 48000.0).sin())
                    .collect(),
                48000,
            );
            let output = audio.mono_at(16000);
            assert_eq!(output.len(), 1600);
            let interior = &output[100..1500];
            (interior.iter().map(|s| s * s).sum::<f32>() / interior.len() as f32).sqrt()
        };
        assert!((resample(1000.0) - 0.5_f32.sqrt()).abs() < 0.01);
        assert!(resample(12000.0) < 0.001);
    }

    #[test]
    fn overlapping_cuts_merge_and_export_the_blended_join() {
        let audio = Audio {
            frames: (0..1000)
                .map(|i| [if i < 500 { 0.5 } else { -0.5 }; 2])
                .collect(),
            rate: 1000,
            channels: 1,
        };
        let plan = Plan::build(
            &audio,
            &[
                Cut {
                    start: 0.4,
                    end: 0.55,
                },
                Cut {
                    start: 0.5,
                    end: 0.6,
                },
            ],
            &[],
        );
        assert_eq!(plan.0.len(), 1);
        let mut wav = Cursor::new(Vec::new());
        plan.write(&audio, &mut wav).unwrap();
        wav.set_position(0);
        let rendered = Audio::read(wav).unwrap();
        assert_eq!(rendered.frames.len(), 792);
        assert!(rendered.frames[396][0].abs() < 0.1);
        assert!(rendered.frames[400][0] < -0.49);
    }

    #[test]
    fn breath_heuristic_distinguishes_quiet_noise_from_loud_speech_and_silence() {
        let gap = Cut {
            start: 0.0,
            end: 0.3,
        };
        let make = |sample| Audio {
            frames: vec![[sample; 2]; 300],
            rate: 1000,
            channels: 1,
        };
        for (sample, found) in [(0.0, false), (0.015, true), (0.6, false)] {
            let audio = make(sample);
            assert_eq!(
                audio
                    .breath_in(gap, |gap| audio.energy_speech(gap))
                    .is_some(),
                found
            );
        }
    }
}
