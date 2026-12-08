# Mimi vs. SpeechTokenizer

Both codecs encoded the same 27.92-second synthesized mono demo. The first three Tab edits remove a filler, shorten a pause, and delete a retake. For each codec, the editor snaps cut boundaries to the nearest complete frame, deletes all eight codebook IDs for those frames, then decodes the remaining frames as one sequence. The Crossfade baseline keeps the original PCM outside the joins and uses 8 ms blends.

| Metric | Mimi (Candle, CPU) | SpeechTokenizer (PyTorch, CPU) |
| --- | ---: | ---: |
| Output sample rate | 24 kHz | 16 kHz |
| Frames/s (frame duration) | 12.5 (80 ms) | 50 (20 ms) |
| Codebooks × vocabulary | 8 × 2,048 | 8 × 1,024 |
| Fixed-width token payload | 1.10 kbps | 4.00 kbps |
| Model load | 0.33 s | 2.11 s |
| Encode demo | 5.01 s | 3.21 s |
| Decode original tokens | 4.83 s | 39.32 s |
| Decode edited tokens | 4.45 s | 41.13 s |
| Frames kept / original | 319 / 349 | 1,278 / 1,396 |
| Edited duration | 25.52 s | 25.56 s |
| SI-SNR ↑ | 9.52 dB | 4.54 dB |
| Log-mel RMSE ↓ | 5.80 dB | 4.05 dB |
| STOI ↑ | 0.927 | 0.892 |
| PESQ-WB ↑ | 2.46 | 1.96 |

These are single-run wall-clock measurements on a four-vCPU Intel Xeon VM, not isolated model-kernel timings; SpeechTokenizer includes Python subprocess transport, and the two benchmark processes overlapped. Payload bitrate excludes containers and metadata. Quality metrics compare **uncut reconstructions**, resampled to 16 kHz and aligned by cross-correlation (measured lags: 0 ms and −0.0625 ms). Crossfade is the identity for the uncut input, so codec reconstruction metrics do not apply.

## Three joins

Each cell gives the output join time, the absolute sample jump at the join, and the largest one-sample jump within ±10 ms. Jumps are in dBFS (more negative is quieter). In the PCM baseline the reported join is the center of the blend.

| Edit | Crossfade | Mimi | SpeechTokenizer |
| --- | --- | --- | --- |
| Filler | 4.083 s / −68.7 / −57.4 | 4.080 s / −89.4 / −74.7 | 4.080 s / −72.2 / −59.2 |
| Pause | 6.622 s / ≤−160 / −72.2 | 6.560 s / −89.0 / −77.5 | 6.640 s / −74.7 / −67.4 |
| Retake | 6.739 s / −43.3 / −30.0 | 6.720 s / −51.1 / −30.4 | 6.760 s / −56.3 / −25.0 |

The retake lands on the next speech onset, so the larger nearby jumps aren't necessarily clicks. The spectrogram shows quiet filler and pause boundaries in all three A/B takes. Mimi changes some of the timing and upper-band energy around the retake onset; SpeechTokenizer follows the Crossfade retake contour more closely in this clip, despite its larger nearby peak jump.

[Crossfade WAV](audio/crossfade.wav) · [Mimi WAV](audio/mimi.wav) · [SpeechTokenizer WAV](audio/speechtokenizer.wav)

![Spectrograms of the filler, pause and retake joins for all three methods](audio/seams.png)

**Recommendation:** Keep Crossfade as the default for instant playback and preserving the original signal. Start with Mimi for token-native editing: it decoded the edited demo about 9× faster, used fewer bits, and scored better on SI-SNR, STOI, and PESQ in this run. SpeechTokenizer is useful when 20 ms cut placement matters; it also gave lower log-mel error here. Neither result establishes a winner across speakers, noisy audio, or cuts mid-phoneme.

## Reproduce

Set the model environment variables in the [README](../README.md). Then from the repo root:

```sh
cargo build --locked --release --features mimi
mkdir -p codec-results
target/release/tab-audio export samples/demo.wav samples/demo-three-cuts.json codec-results/crossfade.wav
target/release/tab-audio codec mimi samples/demo.wav samples/demo-three-cuts.json codec-results/mimi
target/release/tab-audio codec speechtokenizer samples/demo.wav samples/demo-three-cuts.json codec-results/speechtokenizer
python -m pip install numpy scipy matplotlib pystoi pesq
python scripts/compare_codecs.py codec-results codec-results/seams.png > codec-results/quality.json
```

Each codec output directory must be new. It contains the uncut and edited WAVs, raw frame IDs, and CLI timings and snapped cuts.
