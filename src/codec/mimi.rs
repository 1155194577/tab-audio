use super::{Spec, SpeechCodec, TokenTrack};
use crate::{AnyResult, audio::Audio};
use candle_core::{D, Device, Tensor};
use candle_transformers::models::mimi;
use std::path::Path;

pub struct Mimi(mimi::Model);

impl Mimi {
    pub fn load(path: &Path) -> AnyResult<Self> {
        let path = path.to_str().ok_or("Mimi model path must be UTF-8")?;
        Ok(Self(mimi::load(path, Some(8), &Device::Cpu)?))
    }
}

impl SpeechCodec for Mimi {
    fn spec(&self) -> Spec {
        Spec {
            sample_rate: 24000,
            hop: 1920,
            codebooks: 8,
            vocabulary: 2048,
        }
    }

    fn encode(&mut self, audio: &Audio) -> AnyResult<TokenTrack> {
        let spec = self.spec();
        let mut mono = audio.mono_at(spec.sample_rate);
        let samples = mono.len();
        if samples == 0 {
            return TokenTrack::new(spec, samples, Vec::new());
        }
        mono.resize(samples.div_ceil(spec.hop) * spec.hop, 0.0);
        let length = mono.len();
        let tensor = Tensor::from_vec(mono, (1, 1, length), &Device::Cpu)?;
        let codes = self.0.encode(&tensor)?;
        TokenTrack::new(spec, samples, codes.squeeze(0)?.transpose(0, 1)?.to_vec2()?)
    }

    fn decode(&mut self, track: &TokenTrack) -> AnyResult<Audio> {
        let spec = self.spec();
        track.validate(spec)?;
        let n = track.frames.len();
        let data = track.frames.iter().flatten().copied().collect();
        let codes =
            Tensor::from_vec(data, (1, n, spec.codebooks), &Device::Cpu)?.transpose(1, 2)?;
        let decoded = self.0.decode(&codes)?.flatten_all()?;
        if decoded.dim(D::Minus1)? < track.samples {
            return Err("Mimi returned fewer waveform samples than expected".into());
        }
        let pcm = decoded.narrow(0, 0, track.samples)?.to_vec1()?;
        Ok(Audio::mono(pcm, spec.sample_rate))
    }
}
