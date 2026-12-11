use crate::{
    audio::{Audio, Frame, Plan},
    codec::DecodedTake,
};
use cpal::{
    FromSample, SampleFormat, SizedSample,
    traits::{DeviceTrait, HostTrait, StreamTrait},
};
use std::sync::{Arc, Mutex, TryLockError};

pub struct Transport {
    pub plan: Plan,
    pub decoded: Option<Arc<DecodedTake>>,
    pub position: f64,
    pub playing: bool,
    pub stop: Option<f64>,
    pub scrub: Option<Scrub>,
}

pub struct Scrub {
    pub position: f64,
    remaining: f64,
}

impl Transport {
    pub fn scrub_at(&mut self, audio: &Audio, caret: f64) {
        if self.playing && self.stop.is_none() {
            return;
        }
        self.playing = false;
        self.position = audio.at(caret) as f64;
        self.stop = None;
        let rate = f64::from(audio.rate);
        let (position, remaining) = if let Some(codec) = &self.decoded {
            let (start, duration) = codec.preview(caret);
            (start * rate, duration * rate)
        } else {
            let (start, frames) = self.plan.preview(audio, self.position as usize);
            self.position = self.plan.after_blend(self.position as usize) as f64;
            (start as f64, frames as f64)
        };
        self.scrub = (remaining > 0.0).then_some(Scrub {
            position,
            remaining,
        });
    }

    fn sample_at(&self, audio: &Audio, position: f64) -> Option<(f64, Frame)> {
        if let Some(codec) = &self.decoded {
            let rate = f64::from(audio.rate);
            codec
                .locate(position / rate)
                .map(|(time, frame)| (time * rate, frame))
        } else {
            let position = self.plan.skip(position);
            let here = position as usize;
            (here < audio.frames.len()).then(|| {
                let a = self.plan.sample(audio, here);
                let b = self
                    .plan
                    .sample(audio, self.plan.skip(here as f64 + 1.0) as usize);
                let mix = position.fract() as f32;
                (
                    position,
                    [
                        a[0] * (1.0 - mix) + b[0] * mix,
                        a[1] * (1.0 - mix) + b[1] * mix,
                    ],
                )
            })
        }
    }

    fn next_frame(&mut self, audio: &Audio, step: f64) -> Frame {
        if let Some(mut scrub) = self.scrub.take() {
            if let Some((position, frame)) = self.sample_at(audio, scrub.position)
                && position < self.position
            {
                scrub.position = position + step;
                scrub.remaining -= step;
                self.scrub = (scrub.remaining > 0.0).then_some(scrub);
                return frame;
            }
        } else if self.playing {
            if let Some((position, frame)) = self.sample_at(audio, self.position)
                && self.stop.is_none_or(|stop| position < stop)
            {
                self.position = position + step;
                return frame;
            }
            if self.stop.is_none() {
                self.position = audio.frames.len() as f64;
            }
            self.playing = false;
        }
        [0.0; 2]
    }
}

pub fn start(audio: Arc<Audio>, state: Arc<Mutex<Transport>>) -> Result<cpal::Stream, String> {
    let device = cpal::default_host()
        .default_output_device()
        .ok_or("No default audio output")?;
    let config = device.default_output_config().map_err(|e| e.to_string())?;
    let format = config.sample_format();
    let config = config.config();
    let stream = match format {
        SampleFormat::F32 => build::<f32>(&device, &config, audio, state),
        SampleFormat::I16 => build::<i16>(&device, &config, audio, state),
        SampleFormat::U16 => build::<u16>(&device, &config, audio, state),
        SampleFormat::I32 => build::<i32>(&device, &config, audio, state),
        _ => return Err(format!("Unsupported device sample format: {format}")),
    }
    .map_err(|e| e.to_string())?;
    stream.play().map_err(|e| e.to_string())?;
    Ok(stream)
}

fn build<T: SizedSample + FromSample<f32>>(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    audio: Arc<Audio>,
    state: Arc<Mutex<Transport>>,
) -> Result<cpal::Stream, cpal::BuildStreamError> {
    let channels = config.channels as usize;
    let step = audio.rate as f64 / config.sample_rate as f64;
    device.build_output_stream(
        config,
        move |out: &mut [T], _| {
            let mut t = match state.try_lock() {
                Ok(t) => t,
                Err(TryLockError::Poisoned(e)) => e.into_inner(),
                Err(TryLockError::WouldBlock) => {
                    out.fill(T::EQUILIBRIUM);
                    return;
                }
            };
            for frame in out.chunks_mut(channels) {
                let signal = t.next_frame(&audio, step);
                for (channel, sample) in frame.iter_mut().enumerate() {
                    *sample = T::from_sample(if channels == 1 {
                        (signal[0] + signal[1]) * 0.5
                    } else if channel < 2 {
                        signal[channel]
                    } else {
                        0.0
                    });
                }
            }
        },
        |e| eprintln!("Audio stream error: {e}"),
        None,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::edit::Cut;

    #[test]
    fn scrub_restarts_and_crosses_seam_then_leaves_playhead_at_caret() {
        let audio = Audio::mono(
            (0..4_000)
                .map(|i| match i {
                    0..1_000 => 0.25,
                    3_508.. => -0.5,
                    _ => 0.75,
                })
                .collect(),
            1_000,
        );
        let mut t = Transport {
            plan: Plan::build(
                &audio,
                &[Cut {
                    start: 1.0,
                    end: 3.0,
                }],
                &[],
            ),
            decoded: None,
            position: 42.0,
            playing: false,
            stop: None,
            scrub: None,
        };
        t.scrub_at(&audio, 3.9);
        assert_eq!(t.next_frame(&audio, 1.0), [0.25; 2]);
        for _ in 0..1_000 {
            t.next_frame(&audio, 1.0);
        }
        t.scrub_at(&audio, 3.508);
        let frames: Vec<_> = (0..1_500).map(|_| t.next_frame(&audio, 1.0)[0]).collect();
        assert_eq!(frames[0], 0.25);
        assert!(frames[999] > 0.25 && frames[999] < 0.75);
        assert_eq!(frames[1_000], 0.75);
        assert_eq!(frames[1_499], 0.75);
        assert!(t.scrub.is_none());
        assert_eq!(t.next_frame(&audio, 1.0), [0.0; 2]);
        assert_eq!(t.position, 3_508.0);
        t.playing = true;
        assert_eq!(t.next_frame(&audio, 1.0), [-0.5; 2]);

        t.playing = false;
        t.scrub_at(&audio, 2.0);
        let frames: Vec<_> = (0..1_000).map(|_| t.next_frame(&audio, 1.0)[0]).collect();
        assert_eq!(frames[0], 0.25);
        assert!(frames[999] > 0.25 && frames[999] < 0.75);
        assert!(t.scrub.is_none());
        assert_eq!(t.next_frame(&audio, 1.0), [0.0; 2]);
        assert_eq!(t.position, 2_000.0);

        for caret in [3.0, 3.004] {
            t.scrub_at(&audio, caret);
            for _ in 0..1_000 {
                t.next_frame(&audio, 1.0);
            }
            assert!(t.scrub.is_none());
            assert_eq!(t.position, 3_008.0);
        }
        t.playing = true;
        assert_eq!(t.next_frame(&audio, 1.0), [0.75; 2]);
        assert_eq!(t.position, 3_009.0);
    }
}
