use crate::{
    audio::{Audio, Plan},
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
                let mut signal = [0.0; 2];
                if t.playing {
                    let next = if let Some(codec) = &t.decoded {
                        codec
                            .locate(t.position / f64::from(audio.rate))
                            .map(|(time, frame)| (time * f64::from(audio.rate), frame))
                    } else {
                        let position = t.plan.skip(t.position);
                        let here = position as usize;
                        (here < audio.frames.len()).then(|| {
                            let a = t.plan.sample(&audio, here);
                            let b = t
                                .plan
                                .sample(&audio, t.plan.skip(here as f64 + 1.0) as usize);
                            let mix = position.fract() as f32;
                            (
                                position,
                                [
                                    a[0] * (1.0 - mix) + b[0] * mix,
                                    a[1] * (1.0 - mix) + b[1] * mix,
                                ],
                            )
                        })
                    };
                    if let Some((position, frame)) = next
                        && t.stop.is_none_or(|s| position < s)
                    {
                        signal = frame;
                        t.position = position + step;
                    } else {
                        if t.stop.is_none() {
                            t.position = audio.frames.len() as f64;
                        }
                        t.playing = false;
                    }
                }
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
