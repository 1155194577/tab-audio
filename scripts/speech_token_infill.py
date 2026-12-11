"""Prototype CPU SpeechTokenizer infill for a 16 kHz mono PCM WAV."""

import argparse
from contextlib import contextmanager
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from time import perf_counter
import wave

import numpy as np


RATE = 16000
FADE = RATE // 50
SPEC = dict(sample_rate=RATE, hop=320, codebooks=8, vocabulary=1024)
WORKER = Path(__file__).with_name("speech_codec_worker.py")


def read_wav(path):
    with wave.open(str(path), "rb") as source:
        if (source.getframerate(), source.getnchannels(), source.getsampwidth()) != (RATE, 1, 2):
            raise ValueError("source must be a 16 kHz mono 16-bit PCM WAV")
        return np.frombuffer(source.readframes(source.getnframes()), dtype="<i2") / 32768.0


def write_wav(path, pcm):
    with wave.open(str(path), "wb") as output:
        output.setparams((1, 2, RATE, 0, "NONE", "not compressed"))
        output.writeframes(np.rint(pcm * 32768).clip(-32768, 32767).astype("<i2").tobytes())


def synthesize(text, voice):
    with tempfile.TemporaryDirectory() as directory:
        Path(directory, "text.txt").write_text(text, encoding="utf-8")
        raw = subprocess.run(
            ["ffmpeg", "-v", "error", "-nostdin", "-f", "lavfi", "-i",
             f"flite=textfile=text.txt:voice={voice}", "-ar", str(RATE), "-ac", "1", "-f", "s16le", "-"],
            cwd=directory, check=True, stdout=subprocess.PIPE,
        ).stdout
    pcm = np.frombuffer(raw, dtype="<i2") / 32768.0
    active = np.flatnonzero(np.abs(pcm) > 0.01 * np.abs(pcm).max(initial=0))
    if not len(active):
        raise ValueError("TTS did not produce any speech")
    return pcm[max(0, active[0] - FADE):active[-1] + FADE + 1]


@contextmanager
def tokenizer(config, model):
    with subprocess.Popen(
        [os.environ.get("TAB_AUDIO_PYTHON", sys.executable), "-u", str(WORKER), config, model],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True,
    ) as worker:
        def receive():
            line = worker.stdout.readline()
            if not line:
                raise ValueError("SpeechTokenizer worker exited")
            response = json.loads(line)
            if isinstance(response, dict) and "error" in response:
                raise ValueError(response["error"])
            return response

        def exchange(**request):
            worker.stdin.write(json.dumps(request) + "\n")
            worker.stdin.flush()
            return receive()

        try:
            if receive() != SPEC:
                raise ValueError("expected the 16 kHz SpeechTokenizer HuBERT checkpoint")
            yield exchange
        finally:
            worker.stdin.close()


def swap_acoustics(semantic_source, reference):
    return [[frame[0], *reference[i % len(reference)][1:]]
            for i, frame in enumerate(semantic_source)]


def decode(exchange, codes, length):
    pcm = exchange(decode=codes)
    if len(pcm) < length:
        raise ValueError("SpeechTokenizer returned fewer samples than expected")
    return np.asarray(pcm[:length])


def splice(source, start, end, word):
    if not 0 <= start < end <= len(source):
        raise ValueError("gap must be a nonempty range inside the source")
    if len(word) > end - start:
        raise ValueError("synthesized speech does not fit in the gap")
    fade = min(FADE, (end - start) // 2)
    begin = start + (end - start - len(word)) // 2
    out = source.copy()
    out[start:end] = 0
    out[begin:begin + len(word)] = word
    if fade:
        ramp = np.arange(fade) / fade
        for edge, mix in ((slice(start, start + fade), ramp),
                          (slice(end - fade, end), ramp[::-1])):
            out[edge] = source[edge] * (1 - mix) + out[edge] * mix
    return out


def run(args):
    if not args.config or not args.model:
        raise ValueError("set SPEECHTOKENIZER_CONFIG and SPEECHTOKENIZER_MODEL or pass --config and --model")
    if args.output.exists():
        raise ValueError("output directory already exists")

    total_start = perf_counter()
    source = read_wav(args.source)
    start, end = (round(value * RATE) for value in args.gap)
    first, last = (round(value * RATE) for value in args.reference)
    if not 0 <= first < last <= len(source) or not 2 * RATE <= last - first <= 3 * RATE:
        raise ValueError("reference must be a 2–3 second range inside the source")
    if not 0 <= start < end <= len(source):
        raise ValueError("gap must be a nonempty range inside the source")
    reference = source[first:last]

    times = {}

    def timed(name, func, *values, **options):
        tick = perf_counter()
        result = func(*values, **options)
        times[name] = perf_counter() - tick
        return result

    tts = timed("tts", synthesize, args.text, args.voice)
    if len(tts) > end - start:
        raise ValueError(f"TTS needs {len(tts) / RATE:.3f} s; choose a larger gap")
    load_start = perf_counter()
    with tokenizer(args.config, args.model) as exchange:
        times["model_startup"] = perf_counter() - load_start
        tts_codes = timed("encode_tts", exchange, encode=tts.tolist())
        reference_codes = timed("encode_reference", exchange, encode=reference.tolist())
        swapped_codes = timed("swap", swap_acoustics, tts_codes, reference_codes)
        swapped = timed("decode_swap", decode, exchange, swapped_codes, len(tts))
        infilled = timed("splice", splice, source, start, end, swapped)
        cold_pipeline = perf_counter() - total_start
        default = timed("decode_default", decode, exchange, tts_codes, len(tts))
    baseline = splice(source, start, end, default)

    duration = len(tts) / RATE
    warm_pipeline = sum(times[key] for key in
                        ("tts", "encode_tts", "encode_reference", "swap", "decode_swap", "splice"))
    stats = dict(text=args.text, tts_voice=args.voice, source=str(args.source),
                 gap_seconds=[start / RATE, end / RATE], reference_seconds=[first / RATE, last / RATE],
                 reference_frames=len(reference_codes), infill_frames=len(tts_codes),
                 infill_seconds=duration, seconds=times, warm_pipeline_seconds=warm_pipeline,
                 cold_pipeline_seconds=cold_pipeline, warm_rtf=warm_pipeline / duration,
                 cold_rtf=cold_pipeline / duration)
    args.output.mkdir()
    for name, pcm in (("original", source), ("reference", reference), ("tts", tts),
                      ("swap-word", swapped), ("default-word", default),
                      ("infilled", infilled), ("default-infilled", baseline)):
        write_wav(args.output / f"{name}.wav", pcm)
    report = json.dumps(stats, indent=2)
    (args.output / "stats.json").write_text(report + "\n", encoding="utf-8")
    print(report)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path, help="new directory for WAVs and timings")
    parser.add_argument("--text", required=True)
    parser.add_argument("--gap", nargs=2, type=float, required=True, metavar=("START", "END"),
                        help="range to replace, in seconds")
    parser.add_argument("--reference", nargs=2, type=float, required=True, metavar=("START", "END"),
                        help="2–3 second reference range, in seconds")
    parser.add_argument("--voice", choices=("kal", "awb", "rms", "slt"), default="kal",
                        help="Flite TTS source voice (defaults to kal, not the demo's slt)")
    parser.add_argument("--config", default=os.environ.get("SPEECHTOKENIZER_CONFIG"))
    parser.add_argument("--model", default=os.environ.get("SPEECHTOKENIZER_MODEL"))
    try:
        run(parser.parse_args())
    except (ValueError, OSError, OverflowError, subprocess.CalledProcessError, wave.Error) as error:
        parser.exit(1, f"error: {error}\n")


if __name__ == "__main__":
    main()
