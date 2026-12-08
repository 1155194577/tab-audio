#[cfg(feature = "whisper")]
pub fn transcribe(
    audio: &crate::audio::Audio,
    path: &std::path::Path,
) -> crate::AnyResult<Vec<crate::edit::Word>> {
    use crate::edit::Word;
    use whisper_rs::{FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters};

    let mut settings = WhisperContextParameters::default();
    settings.use_gpu(false);
    let ctx = WhisperContext::new_with_params(path, settings)?;
    let mut state = ctx.create_state()?;
    let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
    params.set_language(Some("en"));
    params.set_print_progress(false);
    params.set_print_realtime(false);
    params.set_print_timestamps(false);
    params.set_print_special(false);
    params.set_token_timestamps(true);
    params.set_split_on_word(true);
    params.set_initial_prompt("Um, I, I was thinking, uh, about the recording.");
    state.full(params, &audio.mono_at(16000))?;

    let mut words = Vec::<Word>::new();
    for (paragraph, segment) in state.as_iter().enumerate() {
        let mut tokens = Vec::new();
        let mut word = Vec::new();
        let mut start = 0;
        let mut end = 0;
        let push = |tokens: &mut Vec<_>, word: &mut Vec<u8>, start, end| {
            let text = String::from_utf8_lossy(word).trim().to_owned();
            if !text.is_empty() {
                tokens.push((text, start as f64 / 100.0, end as f64 / 100.0));
            }
            word.clear();
        };
        for i in 0..segment.n_tokens() {
            let Some(token) = segment.get_token(i) else {
                continue;
            };
            if token.token_id() >= ctx.token_eot() {
                continue;
            }
            let text = token.to_bytes()?;
            let boundary = text.first().is_some_and(u8::is_ascii_whitespace);
            let data = token.token_data();
            if boundary {
                push(&mut tokens, &mut word, start, end);
            }
            if word.is_empty() {
                start = data.t0;
                end = start;
            }
            word.extend_from_slice(text);
            end = end.max(data.t1);
        }
        push(&mut tokens, &mut word, start, end);
        let start =
            (segment.start_timestamp() as f64 / 100.0).max(words.last().map_or(0.0, |w| w.end));
        let end = (segment.end_timestamp() as f64 / 100.0).min(audio.duration());
        words.extend(align_words(tokens, start, end, paragraph));
    }
    if words.is_empty() {
        return Err("Whisper did not find any timestamped words".into());
    }
    Ok(words)
}

#[cfg(feature = "whisper")]
fn align_words(
    tokens: Vec<(String, f64, f64)>,
    start: f64,
    end: f64,
    paragraph: usize,
) -> Vec<crate::edit::Word> {
    let n = tokens.len();
    if n == 0 || end <= start {
        return Vec::new();
    }
    let min_length = 0.005_f64.min((end - start) / n as f64);
    let first = tokens[0].1;
    let mut last = (
        0,
        if first >= start && first <= end - n as f64 * min_length {
            first
        } else {
            start
        },
    );
    let mut boundaries = vec![last.1; n + 1];
    let mut anchors = tokens
        .iter()
        .enumerate()
        .skip(1)
        .map(|(i, t)| (i, t.1))
        .chain(std::iter::once((n, end)));
    for (i, time) in &mut anchors {
        if i == n
            || (time >= last.1 + (i - last.0) as f64 * min_length
                && time <= end - (n - i) as f64 * min_length)
        {
            let length = i - last.0;
            for (j, boundary) in boundaries[last.0 + 1..=i].iter_mut().enumerate() {
                *boundary = last.1 + (time - last.1) * (j + 1) as f64 / length as f64;
            }
            boundaries[i] = time;
            last = (i, time);
        }
    }
    tokens
        .into_iter()
        .enumerate()
        .map(|(i, (text, _, end))| {
            let start = boundaries[i];
            let next = boundaries[i + 1];
            let end = if end > start { end.min(next) } else { next };
            crate::edit::Word {
                text,
                start,
                end,
                paragraph,
            }
        })
        .collect()
}

#[cfg(all(test, feature = "whisper"))]
mod tests {
    use super::*;

    #[test]
    fn missing_or_overrunning_whisper_timestamps_keep_separate_words() {
        let tokens = [
            ("hello", 0.1, 0.3),
            ("there", -0.01, -0.01),
            ("how", 0.6, 0.8),
            ("are", 1.05, 1.10),
            ("you?", 1.10, 1.20),
        ]
        .map(|(text, start, end)| (text.to_owned(), start, end))
        .to_vec();
        let words = align_words(tokens, 0.0, 1.0, 0);
        crate::edit::validate(&words, 1.0).unwrap();
        assert_eq!(
            words.iter().map(|w| w.text.as_str()).collect::<Vec<_>>(),
            ["hello", "there", "how", "are", "you?"]
        );
        assert_eq!(words[2].start, 0.6);
        assert_eq!(words[4].end, 1.0);
    }
}

#[cfg(feature = "silero")]
pub fn silero(
    audio: &crate::audio::Audio,
    path: &std::path::Path,
) -> crate::AnyResult<Vec<crate::edit::Cut>> {
    use crate::edit::Cut;
    use ort::{session::Session, value::Tensor};

    let mut model = Session::builder()?
        .with_intra_threads(1)?
        .commit_from_file(path)?;
    let pcm = audio.mono_at(16000);
    let mut state = vec![0.0_f32; 256];
    let mut context = [0.0; 64];
    let mut speech = Vec::<Cut>::new();
    for (i, window) in pcm.chunks(512).enumerate() {
        let mut input = vec![0.0; 576];
        input[..64].copy_from_slice(&context);
        input[64..64 + window.len()].copy_from_slice(window);
        context.copy_from_slice(&input[512..576]);
        let out = model.run(ort::inputs! {
            "input" => Tensor::from_array(([1, 576], input))?,
            "state" => Tensor::from_array(([2, 1, 128], state))?,
            "sr" => Tensor::from_array((Vec::<usize>::new(), vec![16000_i64]))?
        })?;
        state = out["stateN"].try_extract_tensor::<f32>()?.1.to_vec();
        if out["output"].try_extract_tensor::<f32>()?.1[0] >= 0.5 {
            let start = i as f64 * 0.032;
            let end = (start + 0.032).min(audio.duration());
            if let Some(prev) = speech.last_mut()
                && prev.end + 0.001 >= start
            {
                prev.end = end;
            } else {
                speech.push(Cut { start, end });
            }
        }
    }
    Ok(speech)
}

#[cfg(feature = "fish")]
pub fn infill(
    audio: &crate::audio::Audio,
    words: &[crate::edit::Word],
    plan: &crate::audio::Plan,
    cut: crate::edit::Cut,
) -> crate::AnyResult<Vec<u8>> {
    use fish_audio::{
        Client,
        speech::{AudioFormat, InfillRequest, InfillSource, Position},
    };
    use std::io::Cursor;

    let mut original = Cursor::new(Vec::new());
    plan.write(audio, &mut original)?;
    let revised: String = words
        .iter()
        .filter(|w| {
            !(crate::edit::Cut {
                start: w.start,
                end: w.end,
            })
            .overlaps(cut)
        })
        .map(|w| w.text.as_str())
        .collect::<Vec<_>>()
        .join(" ");
    let client = Client::new(std::env::var("FISH_API_KEY")?)?;
    let mut request = InfillRequest::new(
        revised,
        InfillSource::Take {
            audio: original.into_inner().into(),
            start: Position::Seconds(cut.start),
            end: Position::Seconds(cut.end),
        },
    );
    request.format = Some(AudioFormat::Wav);
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()?;
    let bytes = runtime.block_on(async {
        client
            .speech()
            .infill(&request)
            .await?
            .bytes()
            .await
            .map_err(fish_audio::Error::from)
    })?;
    crate::audio::Audio::read(Cursor::new(&bytes))?;
    Ok(bytes.to_vec())
}
