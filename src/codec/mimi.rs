use super::{Spec, SpeechCodec, TokenTrack};
use crate::{AnyResult, audio::Audio};
use candle_core::{D, Device, Tensor};
use candle_transformers::models::mimi;
use std::path::Path;

pub struct Mimi(mimi::Model);

// Each codec frame uses two transformer positions. Keep attention tensors well below the limit.
const CHUNK_FRAMES: usize = 512;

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
        let mut frames = Vec::with_capacity(samples.div_ceil(spec.hop));
        for chunk in mono.chunks(CHUNK_FRAMES * spec.hop) {
            let tensor = Tensor::from_slice(chunk, (1, 1, chunk.len()), &Device::Cpu)?;
            let codes = self.0.encode(&tensor)?;
            frames.extend(codes.squeeze(0)?.transpose(0, 1)?.to_vec2::<u32>()?);
        }
        TokenTrack::new(spec, samples, frames)
    }

    fn decode(&mut self, track: &TokenTrack) -> AnyResult<Audio> {
        let spec = self.spec();
        track.validate(spec)?;
        let mut pcm = Vec::with_capacity(track.samples);
        for chunk in track.frames.chunks(CHUNK_FRAMES) {
            let data = chunk.iter().flatten().copied().collect();
            let codes = Tensor::from_vec(data, (1, chunk.len(), spec.codebooks), &Device::Cpu)?
                .transpose(1, 2)?;
            let decoded = self.0.decode(&codes)?.flatten_all()?;
            let samples = (track.samples - pcm.len()).min(chunk.len() * spec.hop);
            if decoded.dim(D::Minus1)? < samples {
                return Err("Mimi returned fewer waveform samples than expected".into());
            }
            pcm.extend(decoded.narrow(0, 0, samples)?.to_vec1::<f32>()?);
        }
        Ok(Audio::mono(pcm, spec.sample_rate))
    }
}
