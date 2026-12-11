use crate::audio::Audio;
use eframe::egui::Context;
use std::sync::mpsc;

pub use platform::{Recorder, import, record};

pub struct Take {
    pub audio: Audio,
    pub title: String,
}

impl Take {
    fn new(audio: Audio, title: String) -> Result<Self, String> {
        if audio.frames.is_empty() {
            return Err("The audio is empty.".into());
        }
        Ok(Self { audio, title })
    }
}

pub enum Event {
    Cancelled,
    Ready(Take),
    Recording(Recorder),
}

pub type Job = mpsc::Receiver<Result<Event, String>>;

#[cfg(not(target_arch = "wasm32"))]
mod platform {
    use super::*;
    use crate::audio::Frame;
    use cpal::{
        FromSample, SampleFormat, SizedSample,
        traits::{DeviceTrait, HostTrait, StreamTrait},
    };
    use std::sync::{Arc, Mutex};

    type Capture = Arc<Mutex<Result<Vec<Frame>, String>>>;

    pub struct Recorder {
        stream: cpal::Stream,
        capture: Capture,
        rate: u32,
        channels: u16,
    }

    impl Recorder {
        fn start() -> Result<Self, String> {
            let device = cpal::default_host()
                .default_input_device()
                .ok_or("No default microphone was found.")?;
            let supported = device.default_input_config().map_err(|e| e.to_string())?;
            let config = supported.config();
            let capture = Arc::new(Mutex::new(Ok(Vec::new())));
            let stream = match supported.sample_format() {
                SampleFormat::F32 => build::<f32>(&device, &config, &capture),
                SampleFormat::F64 => build::<f64>(&device, &config, &capture),
                SampleFormat::I16 => build::<i16>(&device, &config, &capture),
                SampleFormat::I24 => build::<cpal::I24>(&device, &config, &capture),
                SampleFormat::I32 => build::<i32>(&device, &config, &capture),
                SampleFormat::U16 => build::<u16>(&device, &config, &capture),
                format => return Err(format!("Unsupported microphone sample format: {format}")),
            }
            .map_err(|e| e.to_string())?;
            stream.play().map_err(|e| e.to_string())?;
            Ok(Self {
                stream,
                capture,
                rate: config.sample_rate,
                channels: config.channels.min(2),
            })
        }

        pub fn finish(self, ctx: &Context) -> Job {
            drop(self.stream);
            let frames = std::mem::replace(&mut *self.capture.lock().unwrap(), Ok(Vec::new()));
            complete(
                ctx,
                frames.and_then(|frames| {
                    Take::new(
                        Audio {
                            frames,
                            rate: self.rate,
                            channels: self.channels,
                        },
                        "Voice recording".into(),
                    )
                    .map(Event::Ready)
                }),
            )
        }
    }

    fn build<T: SizedSample>(
        device: &cpal::Device,
        config: &cpal::StreamConfig,
        capture: &Capture,
    ) -> Result<cpal::Stream, cpal::BuildStreamError>
    where
        f32: FromSample<T>,
    {
        let channels = usize::from(config.channels);
        let data = capture.clone();
        let errors = capture.clone();
        device.build_input_stream(
            config,
            move |samples: &[T], _| {
                if let Ok(frames) = &mut *data.lock().unwrap() {
                    frames.extend(samples.chunks_exact(channels).map(|frame| {
                        [
                            frame[0].to_sample(),
                            frame[usize::from(channels > 1)].to_sample(),
                        ]
                    }));
                }
            },
            move |error| *errors.lock().unwrap() = Err(error.to_string()),
            None,
        )
    }

    fn complete(ctx: &Context, result: Result<Event, String>) -> Job {
        let (send, receive) = mpsc::channel();
        let _ = send.send(result);
        ctx.request_repaint();
        receive
    }

    pub fn record(ctx: &Context) -> Job {
        complete(ctx, Recorder::start().map(Event::Recording))
    }

    pub fn import(ctx: &Context) -> Job {
        let (send, receive) = mpsc::channel();
        let ctx = ctx.clone();
        std::thread::spawn(move || {
            let result = (|| {
                let Some(path) = rfd::FileDialog::new()
                    .add_filter("WAV audio", &["wav"])
                    .pick_file()
                else {
                    return Ok(Event::Cancelled);
                };
                let title = path
                    .file_name()
                    .map(|name| name.to_string_lossy().into_owned())
                    .unwrap_or_else(|| "Imported audio".into());
                let audio =
                    Audio::read_wav(&path).map_err(|e| format!("Could not read WAV: {e}"))?;
                Take::new(audio, title).map(Event::Ready)
            })();
            let _ = send.send(result);
            ctx.request_repaint();
        });
        receive
    }
}

#[cfg(target_arch = "wasm32")]
mod platform {
    use super::*;
    use js_sys::{Float32Array, Promise};
    use wasm_bindgen::{JsCast, JsValue, prelude::wasm_bindgen};
    use wasm_bindgen_futures::{JsFuture, spawn_local};

    #[wasm_bindgen(module = "/src/input_web.js")]
    extern "C" {
        #[wasm_bindgen(js_name = importAudio)]
        fn import_audio() -> Promise;

        #[wasm_bindgen(js_name = recordVoice)]
        fn record_voice() -> Promise;

        type BrowserRecorder;
        #[wasm_bindgen(method)]
        fn stop(this: &BrowserRecorder) -> Promise;
        #[wasm_bindgen(method)]
        fn cancel(this: &BrowserRecorder);
        #[wasm_bindgen(method, getter)]
        fn ended(this: &BrowserRecorder) -> bool;
        #[wasm_bindgen(method)]
        fn feedback(this: &BrowserRecorder) -> JsValue;

        type DecodedAudio;
        #[wasm_bindgen(method, getter)]
        fn name(this: &DecodedAudio) -> String;
        #[wasm_bindgen(method, getter)]
        fn rate(this: &DecodedAudio) -> u32;
        #[wasm_bindgen(method, getter)]
        fn left(this: &DecodedAudio) -> Float32Array;
        #[wasm_bindgen(method, getter)]
        fn right(this: &DecodedAudio) -> Option<Float32Array>;
        #[wasm_bindgen(method, getter)]
        fn wav(this: &DecodedAudio) -> Option<js_sys::Uint8Array>;
    }

    pub struct Recorder(Option<BrowserRecorder>);

    impl Recorder {
        pub fn finish(mut self, ctx: &Context) -> Job {
            run(ctx, self.0.take().unwrap().stop(), decoded)
        }

        pub fn ended(&self) -> bool {
            self.0.as_ref().unwrap().ended()
        }

        pub fn feedback(&self) -> JsValue {
            self.0.as_ref().unwrap().feedback()
        }
    }

    impl Drop for Recorder {
        fn drop(&mut self) {
            if let Some(recorder) = self.0.take() {
                recorder.cancel();
            }
        }
    }

    fn decoded(value: JsValue) -> Result<Event, String> {
        if value.is_null() {
            return Ok(Event::Cancelled);
        }
        let source: DecodedAudio = value.unchecked_into();
        if let Some(bytes) = source.wav() {
            let audio = Audio::read(std::io::Cursor::new(bytes.to_vec()))
                .map_err(|error| format!("Could not decode this WAV: {error}"))?;
            return Take::new(audio, source.name()).map(Event::Ready);
        }
        let left = source.left().to_vec();
        let (channels, frames) = match source.right() {
            Some(right) => (
                2,
                left.into_iter()
                    .zip(right.to_vec())
                    .map(|(l, r)| [l, r])
                    .collect(),
            ),
            None => (1, left.into_iter().map(|sample| [sample; 2]).collect()),
        };
        Take::new(
            Audio {
                frames,
                rate: source.rate(),
                channels,
            },
            source.name(),
        )
        .map(Event::Ready)
    }

    fn run(
        ctx: &Context,
        promise: Promise,
        map: impl FnOnce(JsValue) -> Result<Event, String> + 'static,
    ) -> Job {
        let (send, receive) = mpsc::channel();
        let ctx = ctx.clone();
        spawn_local(async move {
            let result = JsFuture::from(promise)
                .await
                .map_err(|error| {
                    js_sys::Reflect::get(&error, &"message".into())
                        .ok()
                        .and_then(|message| message.as_string())
                        .unwrap_or_else(|| "The browser could not open the audio source.".into())
                })
                .and_then(map);
            let _ = send.send(result);
            ctx.request_repaint();
        });
        receive
    }

    pub fn record(ctx: &Context) -> Job {
        run(ctx, record_voice(), |value| {
            Ok(Event::Recording(Recorder(Some(value.unchecked_into()))))
        })
    }

    pub fn import(ctx: &Context) -> Job {
        run(ctx, import_audio(), decoded)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::audio::Plan;

    #[test]
    fn new_take_rejects_empty_audio_and_exports_original_samples() {
        assert!(Take::new(Audio::mono(vec![], 48_000), "Empty".into()).is_err());
        let take = Take::new(
            Audio::mono(vec![0.0, 0.5, -0.5], 48_000),
            "Voice recording".into(),
        )
        .unwrap();
        let mut wav = std::io::Cursor::new(Vec::new());
        Plan::build(&take.audio, &[], &[])
            .write(&take.audio, &mut wav)
            .unwrap();
        wav.set_position(0);
        let rendered = Audio::read(wav).unwrap();
        assert_eq!(rendered.rate, 48_000);
        assert_eq!(rendered.channels, 1);
        assert_eq!(rendered.frames.len(), 3);
        assert!((rendered.frames[1][0] - 0.5).abs() < 0.0001);
        assert!((rendered.frames[2][0] + 0.5).abs() < 0.0001);
    }
}
