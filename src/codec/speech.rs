use super::{Spec, SpeechCodec, TokenTrack};
use crate::{AnyResult, audio::Audio};
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use std::{
    io::{BufRead, BufReader, BufWriter, Write},
    path::Path,
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
};

pub struct SpeechTokenizer {
    child: Child,
    input: BufWriter<ChildStdin>,
    output: BufReader<ChildStdout>,
    spec: Spec,
}

impl SpeechTokenizer {
    pub fn load(config: &Path, weights: &Path) -> AnyResult<Self> {
        let mut child =
            Command::new(std::env::var_os("TAB_AUDIO_PYTHON").unwrap_or_else(|| "python3".into()))
                .args([
                    "-u",
                    "-c",
                    include_str!("../../scripts/speech_codec_worker.py"),
                ])
                .arg(config)
                .arg(weights)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .spawn()?;
        let mut service = Self {
            input: BufWriter::new(child.stdin.take().unwrap()),
            output: BufReader::new(child.stdout.take().unwrap()),
            child,
            spec: Spec {
                sample_rate: 16000,
                hop: 320,
                codebooks: 8,
                vocabulary: 1024,
            },
        };
        let reported: Spec = service.receive()?;
        if reported != service.spec {
            return Err(
                "Expected the 16 kHz SpeechTokenizer HuBERT checkpoint with 8 codebooks".into(),
            );
        }
        service.spec = reported;
        Ok(service)
    }

    fn receive<T: DeserializeOwned>(&mut self) -> AnyResult<T> {
        let mut line = String::new();
        if self.output.read_line(&mut line)? == 0 {
            return Err(
                "SpeechTokenizer worker exited; check the Python dependencies and checkpoint"
                    .into(),
            );
        }
        #[derive(serde::Deserialize)]
        #[serde(untagged)]
        enum Response<T> {
            Error { error: String },
            Ok(T),
        }
        match serde_json::from_str(&line)? {
            Response::Ok(value) => Ok(value),
            Response::Error { error } => Err(error.into()),
        }
    }

    fn exchange<T: DeserializeOwned>(&mut self, request: &Value) -> AnyResult<T> {
        serde_json::to_writer(&mut self.input, request)?;
        self.input.write_all(b"\n")?;
        self.input.flush()?;
        self.receive()
    }
}

impl Drop for SpeechTokenizer {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl SpeechCodec for SpeechTokenizer {
    fn spec(&self) -> Spec {
        self.spec
    }

    fn encode(&mut self, audio: &Audio) -> AnyResult<TokenTrack> {
        let pcm = audio.mono_at(self.spec.sample_rate);
        if pcm.is_empty() {
            return TokenTrack::new(self.spec, 0, Vec::new());
        }
        let len = pcm.len();
        let frames = self.exchange(&json!({"encode": pcm}))?;
        TokenTrack::new(self.spec, len, frames)
    }

    fn decode(&mut self, track: &TokenTrack) -> AnyResult<Audio> {
        track.validate(self.spec)?;
        let mut pcm: Vec<f32> = self.exchange(&json!({"decode": track.frames}))?;
        if pcm.len() < track.samples {
            return Err("SpeechTokenizer returned fewer waveform samples than expected".into());
        }
        pcm.truncate(track.samples);
        Ok(Audio::mono(pcm, self.spec.sample_rate))
    }
}
