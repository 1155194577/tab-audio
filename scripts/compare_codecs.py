"""Measure codec reconstruction and plot the same three joins for every renderer."""

import argparse
import json
import math
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
from pesq import pesq
from pystoi import stoi
from scipy import signal
from scipy.io import wavfile

RATE = 16000


def read(path):
    rate, x = wavfile.read(path)
    x = x.astype(float) / 32768
    divisor = math.gcd(rate, RATE)
    return signal.resample_poly(x, RATE // divisor, rate // divisor) if rate != RATE else x


def aligned(ref, decoded):
    r = signal.correlate(decoded, ref)
    lags = signal.correlation_lags(len(decoded), len(ref))
    inside = abs(lags) <= RATE // 10
    offset = int(lags[inside][np.argmax(r[inside])])
    a, b = ref[max(-offset, 0):], decoded[max(offset, 0):]
    n = min(len(a), len(b))
    return a[:n], b[:n], offset


def mel_db(x):
    hz, _, sx = signal.stft(x, RATE, nperseg=400, noverlap=240, nfft=512)
    mel = 2595 * np.log10(1 + hz / 700)
    edges = np.linspace(mel[0], mel[-1], 42)
    filters = np.stack([np.maximum(0, np.minimum((mel - l) / (c - l), (h - mel) / (h - c)))
                        for l, c, h in zip(edges, edges[1:], edges[2:])])
    return 10 * np.log10(np.maximum(filters @ (abs(sx) ** 2), 1e-8))


def score(ref, candidate):
    a, b, lag = aligned(ref, candidate)
    az, bz = a - a.mean(), b - b.mean()
    target = az * (np.dot(az, bz) / np.dot(az, az))
    return dict(
        lag_ms=1000 * lag / RATE,
        si_snr_db=float(10 * np.log10(np.dot(target, target) / np.sum((bz - target) ** 2))),
        log_mel_rmse_db=float(np.sqrt(np.mean((mel_db(a) - mel_db(b)) ** 2))),
        stoi=float(stoi(a, b, RATE)),
        pesq_wb=float(pesq(RATE, a, b, "wb")),
    )


def seam_score(x, seconds):
    i = round(seconds * RATE)
    before_after = np.diff(x[i - 160:i + 161])
    at = abs(x[i] - x[i - 1])
    peak = np.max(np.abs(before_after))
    return dict(seconds=seconds, jump_dbfs=float(20 * np.log10(max(at, 1e-8))),
                peak_10ms_dbfs=float(20 * np.log10(max(peak, 1e-8))))


def crossfade_centers(cuts):
    removed = 0
    for cut in cuts:
        a, b = (round(cut[key] * RATE) for key in ("start", "end"))
        fade = RATE // 125
        yield (a - removed - fade / 2) / RATE
        removed += b - a + fade


def plot(join_sets, output):
    fig, axes = plt.subplots(3, 3, figsize=(12, 7), sharex=True, sharey=True, layout="constrained")
    kinds = ["1. Filler", "2. Pause", "3. Retake"]
    for col, (method, x, times) in enumerate(join_sets):
        for row, at in enumerate(times):
            ax = axes[row, col]
            mid = round(at * RATE)
            region = x[mid - RATE // 4:mid + RATE // 4]
            hz, t, sx = signal.stft(region, RATE, nperseg=192, noverlap=160, nfft=256)
            pcm_db = 20 * np.log10(np.maximum(abs(sx), 1e-5))
            im = ax.pcolormesh(t - .25, hz / 1000, pcm_db, shading="auto", vmin=-72, vmax=-18, cmap="magma")
            ax.axvline(0, color="white", linewidth=.8, linestyle="--")
            if row == 0:
                ax.set_title(method)
            if col == 0:
                ax.set_ylabel(f"{kinds[row]}\nFrequency (kHz)")
            if row == 2:
                ax.set_xlabel("Time from join (s)")
    fig.colorbar(im, ax=axes, label="Magnitude (dBFS)")
    fig.savefig(output, dpi=150)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("work", type=Path, help="directory containing both codec CLI output dirs and crossfade.wav")
    parser.add_argument("plot", type=Path)
    parser.add_argument("--reference", type=Path, default=Path("samples/demo.wav"))
    parser.add_argument("--cuts", type=Path, default=Path("samples/demo-three-cuts.json"))
    args = parser.parse_args()
    ref = read(args.reference)
    crossfade = list(crossfade_centers(json.loads(args.cuts.read_text())))
    join_sets = [("Crossfade", read(args.work / "crossfade.wav"), crossfade)]
    report = {"Crossfade": {"seams": [seam_score(join_sets[0][1], t) for t in crossfade]}}
    for name, folder in [("Mimi", "mimi"), ("SpeechTokenizer", "speechtokenizer")]:
        path = args.work / folder
        stats = json.loads((path / "stats.json").read_text())
        edited = read(path / "edited.wav")
        times = stats["seam_seconds"]
        join_sets.append((name, edited, times))
        report[name] = {
            **stats,
            **score(ref, read(path / "reconstructed.wav")),
            "seams": [seam_score(edited, t) for t in times],
        }
    plot(join_sets, args.plot)
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
