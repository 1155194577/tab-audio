# CPU SpeechTokenizer token-swap infill

Generate a word with Flite on CPU, then encode only that word and a 2–3 second voice excerpt. Each 20 ms output frame keeps the TTS word's layer 0 (semantic) token and borrows layers 1–7 (acoustic residuals) together from the corresponding frame of the reference excerpt, wrapping if needed. Decode just those frames, center the audio in the requested gap, and blend with the source over up to 20 ms at each inner edge. The rest of the source PCM is untouched. This is an offline experiment, not an editor feature.

## Reproduce

Use the [SpeechTokenizer checkpoint and Python environment in the README](../README.md#token-editing), plus FFmpeg with the `flite` filter enabled (`ffmpeg -filters`). Run from the repo root using a new output directory:

```sh
"$TAB_AUDIO_PYTHON" scripts/speech_token_infill.py samples/demo.wav infill-results \
  --text Meanwhile --gap 6.9105 8.1744 --reference 1.1 3.6
```

The bundled voice is Flite's `slt`; the speech source defaults to a different Flite voice, `kal`. Supply a mono 16 kHz, 16-bit PCM WAV and choose a gap long enough to fit the synthesized word. The script refuses to truncate an overlong word.

Compare `original.wav`, `reference.wav`, `infilled.wav` (token swap), and `default-infilled.wav` (the same gap and splice, but decoding all eight original TTS layers). The isolated word variants and raw TTS are also saved. No full-clip token cache is read or generated. `stats.json` records the wall-clock timings and real-time factors. Run model-free tests with `python -m unittest discover -s scripts -p 'test_*.py'`.

## Bundled demo result

One run on an Intel Xeon Linux VM with PyTorch 2.6.0 CPU and the repo worker's four-thread cap. Build jobs also ran on the VM, so the numbers are not isolated benchmarks.

| Stage | Wall time |
| --- | ---: |
| Flite TTS | 0.065 s |
| Worker/model startup | 3.655 s |
| Encode the 0.652 s TTS word (33 frames) | 1.752 s |
| Encode the 2.500 s reference (125 frames) | 2.339 s |
| Swap RVQ layers | 0.025 ms |
| Decode swapped tokens | 1.598 s |
| Splice | 0.003 s |
| Decode untouched TTS tokens (comparison only, run second) | 0.397 s |

The main path took **5.756 s excluding startup (8.83× real time)** and **9.415 s including startup (14.44×)**, relative to the synthesized word's duration. Both infilled WAVs had the source's exact length and identical samples outside the gap.

Direct swapping moved median estimated pitch from **103 Hz** (default decode) to **168 Hz**, close to the **165 Hz** reference (autocorrelation on voiced frames). Pitch alone is not a speaker match. A CPU Wav2Vec2 greedy transcript recovered “Meanwhile” from the unswapped word and context, but returned “MAKE WIL” from the swapped word alone and “AN WHILE” in context. This is one synthetic clip and not a human listening test; the result suggests the swap can change acoustic character but is not reliable voice cloning or even reliably intelligible. The residuals of one phoneme are not necessarily appropriate for the semantic tokens of another.

A conditioned residual predictor would be the next comparison. [USLM](https://github.com/0nutation/USLM) predicts subsequent layers conditioned on layer 0, but its published setup uses a CUDA-specific dependency. [OpenVoice V2](https://github.com/myshell-ai/OpenVoice) is a separate waveform converter, not a SpeechTokenizer residual predictor. Neither was benchmarked here.
