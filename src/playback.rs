use crate::{
    audio::{Audio, Frame, Plan},
    codec::DecodedTake,
    edit::Cut,
    infill::Timeline,
};
use cpal::{
    FromSample, SampleFormat, SizedSample,
    traits::{DeviceTrait, HostTrait, StreamTrait},
};
use std::sync::{Arc, Mutex, TryLockError, Weak};

pub struct Transport {
    pub timeline: Option<Arc<Timeline>>,
    #[cfg(target_arch = "wasm32")]
    pub speech: Option<usize>,
    pub plan: Plan,
    pub decoded: Option<Arc<DecodedTake>>,
    pub position: f64,
    pub last_played: Option<f64>,
    pub playing: bool,
    pub stop: Option<f64>,
    pub scrub: Option<Scrub>,
}

pub struct Scrub {
    pub position: f64,
    pub word: usize,
    end: f64,
}

impl Transport {
    pub fn scrub_word(&mut self, audio: &Audio, caret: f64, word: Option<(usize, Cut)>) {
        #[cfg(target_arch = "wasm32")]
        {
            self.speech = None;
        }
        self.playing = false;
        self.last_played = None;
        let caret = audio.at(caret);
        self.position = if self.decoded.is_none() {
            self.plan.after_blend(caret)
        } else {
            caret
        } as f64;
        self.stop = None;
        self.scrub = word.and_then(|(word, span)| {
            let mut start = audio.at(span.start);
            if self.decoded.is_none() {
                start = self.plan.after_blend(start);
            }
            let end = audio.at(span.end);
            (start < end).then_some(Scrub {
                position: start as f64,
                word,
                end: end as f64,
            })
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
        #[cfg(target_arch = "wasm32")]
        if self.speech.is_some() {
            return [0.0; 2];
        }
        if let Some(mut scrub) = self.scrub.take() {
            if let Some((position, frame)) = self.sample_at(audio, scrub.position)
                && position < scrub.end
            {
                scrub.position = position + step;
                self.scrub = (scrub.position < scrub.end).then_some(scrub);
                return frame;
            }
        } else if self.playing {
            if let Some((position, frame)) = self.sample_at(audio, self.position)
                && self.stop.is_none_or(|stop| position < stop)
            {
                #[cfg(target_arch = "wasm32")]
                if self.stop.is_none()
                    && let Some((index, span)) = self.timeline.as_ref().and_then(|timeline| {
                        let start = timeline
                            .inserts
                            .partition_point(|span| span.frames.end as f64 <= self.position);
                        timeline.inserts[start..]
                            .iter()
                            .enumerate()
                            .take_while(|(_, span)| span.frames.start as f64 <= position)
                            .find(|(_, span)| span.pending)
                            .map(|(index, span)| (start + index, span))
                    })
                {
                    self.position = span.frames.end as f64;
                    self.speech = Some(index);
                    return [0.0; 2];
                }
                self.position = position + step;
                #[cfg(target_arch = "wasm32")]
                if self.stop.is_none()
                    && let Some(timeline) = &self.timeline
                {
                    let next = timeline
                        .inserts
                        .partition_point(|span| span.frames.start as f64 <= position);
                    if let Some(span) = timeline.inserts[next..]
                        .iter()
                        .take_while(|span| (span.frames.start as f64) < self.position)
                        .find(|span| span.pending)
                    {
                        self.position = span.frames.start as f64;
                    }
                }
                if self.stop.is_none() {
                    self.last_played = Some(position);
                }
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

pub fn start(audio: &Arc<Audio>, state: &Arc<Mutex<Transport>>) -> Result<cpal::Stream, String> {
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

fn build<T: SizedSample + FromSample<f32> + 'static>(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    audio: &Arc<Audio>,
    state: &Arc<Mutex<Transport>>,
) -> Result<cpal::Stream, cpal::BuildStreamError> {
    let channels = config.channels as usize;
    let step = audio.rate as f64 / config.sample_rate as f64;
    let mut render = output_callback(Arc::downgrade(audio), Arc::downgrade(state), channels, step);
    device.build_output_stream(
        config,
        move |out: &mut [T], _| render(out),
        |e| eprintln!("Audio stream error: {e}"),
        None,
    )
}

fn output_callback<T: SizedSample + FromSample<f32>>(
    audio: Weak<Audio>,
    state: Weak<Mutex<Transport>>,
    channels: usize,
    step: f64,
) -> impl FnMut(&mut [T]) {
    move |out| {
        let (Some(audio), Some(state)) = (audio.upgrade(), state.upgrade()) else {
            out.fill(T::EQUILIBRIUM);
            return;
        };
        let mut t = match state.try_lock() {
            Ok(t) => t,
            Err(TryLockError::Poisoned(e)) => e.into_inner(),
            Err(TryLockError::WouldBlock) => {
                out.fill(T::EQUILIBRIUM);
                return;
            }
        };
        let timeline = t.timeline.clone();
        let audio = timeline
            .as_ref()
            .map_or(audio.as_ref(), |timeline| &timeline.audio);
        for frame in out.chunks_mut(channels) {
            let signal = t.next_frame(audio, step);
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
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn last_played_tracks_rendered_source_through_a_cut_and_eof() {
        let audio = Audio::mono(vec![0.5; 400], 1_000);
        let cut = Cut {
            start: 0.1,
            end: 0.2,
        };
        let mut t = Transport {
            timeline: None,
            plan: Plan::build(&audio, &[cut], &[]),
            decoded: None,
            position: 99.0,
            last_played: None,
            playing: true,
            stop: None,
            scrub: None,
        };
        t.next_frame(&audio, 1.0);
        assert_eq!(t.last_played, Some(99.0));
        t.next_frame(&audio, 1.0);
        assert_eq!(t.last_played, Some(208.0));
        while t.playing {
            t.next_frame(&audio, 1.0);
        }
        assert_eq!(t.position, 400.0);
        assert_eq!(t.last_played, Some(399.0));
        t.scrub_word(&audio, 0.0, Some((0, cut)));
        assert_eq!(t.last_played, None);
    }

    #[test]
    fn retained_output_callback_releases_session_and_falls_silent() {
        let audio = Arc::new(Audio::mono(vec![0.5; 8], 48_000));
        let state = Arc::new(Mutex::new(Transport {
            timeline: None,
            plan: Plan(vec![]),
            decoded: None,
            position: 0.0,
            last_played: None,
            playing: true,
            stop: None,
            scrub: None,
        }));
        let weak_audio = Arc::downgrade(&audio);
        let weak_state = Arc::downgrade(&state);
        let mut render = output_callback(weak_audio.clone(), weak_state.clone(), 2, 1.0);
        let mut samples = [0.0_f32; 4];
        render(&mut samples);
        assert_eq!(samples, [0.5; 4]);

        drop(audio);
        drop(state);
        assert!(weak_audio.upgrade().is_none());
        assert!(weak_state.upgrade().is_none());
        render(&mut samples);
        assert_eq!(samples, [0.0; 4]);
    }

    #[test]
    fn scrub_plays_only_the_landing_word_and_parks_at_either_edge() {
        let audio = Audio::mono(
            (0..400)
                .map(|i| match i {
                    100..200 => 0.25,
                    200..300 => 0.75,
                    _ => -0.5,
                })
                .collect(),
            1_000,
        );
        let mut t = Transport {
            timeline: None,
            plan: Plan::build(&audio, &[], &[]),
            decoded: None,
            position: 42.0,
            last_played: None,
            playing: true,
            stop: None,
            scrub: None,
        };
        let first = Cut {
            start: 0.1,
            end: 0.2,
        };
        let second = Cut {
            start: 0.2,
            end: 0.3,
        };
        t.scrub_word(&audio, first.end, Some((0, first)));
        assert_eq!(t.next_frame(&audio, 1.0), [0.25; 2]);
        for caret in [second.start, second.end] {
            t.scrub_word(&audio, caret, Some((1, second)));
            assert_eq!(t.scrub.as_ref().unwrap().word, 1);
            for _ in 0..100 {
                assert_eq!(t.next_frame(&audio, 1.0), [0.75; 2]);
            }
            assert!(t.scrub.is_none());
            assert_eq!(t.next_frame(&audio, 1.0), [0.0; 2]);
            assert_eq!(t.position, audio.at(caret) as f64);
        }
        t.scrub_word(&audio, first.start, Some((0, first)));
        t.scrub_word(&audio, second.start, None);
        assert_eq!(t.next_frame(&audio, 1.0), [0.0; 2]);
        assert_eq!(t.position, 200.0);

        t.plan = Plan::build(&audio, &[first], &[]);
        t.scrub_word(&audio, second.end, Some((1, second)));
        assert_eq!(t.next_frame(&audio, 1.0), [0.75; 2]);
        assert_eq!(t.scrub.as_ref().unwrap().position, 209.0);
    }

    #[test]
    fn scrub_at_a_cut_end_resumes_after_the_blend() {
        let audio = Audio::mono(
            (0..400)
                .map(|i| if (200..208).contains(&i) { 0.25 } else { 0.75 })
                .collect(),
            1_000,
        );
        let cut = Cut {
            start: 0.1,
            end: 0.2,
        };
        let mut t = Transport {
            timeline: None,
            plan: Plan::build(&audio, &[cut], &[]),
            decoded: None,
            position: 0.0,
            last_played: None,
            playing: false,
            stop: None,
            scrub: None,
        };
        t.scrub_word(&audio, cut.end, None);
        assert_eq!(t.next_frame(&audio, 1.0), [0.0; 2]);
        t.playing = true;
        assert_eq!(t.next_frame(&audio, 1.0), [0.75; 2]);
        assert_eq!(t.position, 209.0);
    }
}
