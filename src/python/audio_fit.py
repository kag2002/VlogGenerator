"""Trim silences and gently time-fit narration takes into video slots (ported from Voicebox, MIT).

Removes leading/trailing silence, shortens inner pauses longer than max_pause,
and optionally applies pitch-preserving compression (up to 1.35x) via
python-stretch (if installed) or ffmpeg's atempo filter.
"""

from __future__ import annotations

import argparse
import json
import subprocess

import numpy as np
import soundfile as sf

FITS_MAX = 1.15
TIGHT_MAX = 1.35
SILENCE_DB = -45.0
EDGE_PAD_SECONDS = 0.03
MAX_PAUSE_SECONDS = 0.30
PAUSE_DB = -40.0


def trim_silence(audio: np.ndarray, sr: int, threshold_db: float = SILENCE_DB) -> np.ndarray:
    """Drop leading and trailing audio quieter than threshold_db below the peak."""
    if not len(audio):
        return audio
    mono = audio.mean(axis=1) if audio.ndim == 2 else audio
    peak = float(np.max(np.abs(mono)))
    if peak <= 0:
        return audio[:0]
    frame = max(int(0.01 * sr), 1)
    n = len(mono) // frame
    if n == 0:
        return audio
    rms = np.sqrt((mono[: n * frame].reshape(n, frame).astype(np.float64) ** 2).mean(axis=1))
    loud = np.nonzero(20 * np.log10(rms / peak + 1e-12) > threshold_db)[0]
    if not len(loud):
        return audio[:0]
    pad = int(EDGE_PAD_SECONDS * sr)
    start = max(int(loud[0]) * frame - pad, 0)
    end = min((int(loud[-1]) + 1) * frame + pad, len(audio))
    return audio[start:end]


def shorten_pauses(
    audio: np.ndarray,
    sr: int,
    max_pause: float = MAX_PAUSE_SECONDS,
    threshold_db: float = PAUSE_DB,
) -> np.ndarray:
    """Cut each inner pause longer than max_pause down to max_pause, crossfading joins."""
    if max_pause <= 0:
        return audio
    mono = audio.mean(axis=1) if audio.ndim == 2 else audio
    frame = max(int(0.01 * sr), 1)
    n = len(mono) // frame
    peak = float(np.max(np.abs(mono))) if len(mono) else 0.0
    if n < 3 or peak <= 0:
        return audio
    rms = np.sqrt((mono[: n * frame].reshape(n, frame).astype(np.float64) ** 2).mean(axis=1))
    quiet = 20 * np.log10(rms / peak + 1e-12) <= threshold_db
    keep_frames = max(int(max_pause * sr / frame), 2)
    fade = min(frame, int(0.005 * sr)) or 1
    pieces: list[np.ndarray] = []
    cursor = 0
    i = 0
    while i < n:
        if not quiet[i]:
            i += 1
            continue
        j = i
        while j < n and quiet[j]:
            j += 1
        if i > 0 and j < n and j - i > keep_frames:
            half = keep_frames // 2
            cut_from = (i + half) * frame
            cut_to = (j - (keep_frames - half)) * frame
            head = audio[cursor:cut_from].copy()
            ramp = np.linspace(1.0, 0.0, fade, dtype=np.float32)
            if audio.ndim == 2:
                ramp = ramp[:, np.newaxis]
            head[-fade:] = head[-fade:] * ramp + audio[cut_to - fade : cut_to] * ramp[::-1]
            pieces.append(head)
            cursor = cut_to
        i = j
    if not pieces:
        return audio
    pieces.append(audio[cursor:])
    return np.concatenate(pieces, axis=0)


def tidy(audio: np.ndarray, sr: int, max_pause: float = MAX_PAUSE_SECONDS) -> np.ndarray:
    trimmed = trim_silence(audio, sr)
    return shorten_pauses(trimmed, sr, max_pause=max_pause)


def classify(ratio: float) -> str:
    if ratio <= FITS_MAX:
        return "fits"
    if ratio <= TIGHT_MAX:
        return "tight"
    return "overflow"


def needed_factor(ratio: float, max_factor: float = TIGHT_MAX) -> float:
    return min(max(ratio, 1.0), max_factor)


def stretch(audio: np.ndarray, sr: int, factor: float, ffmpeg_bin: str = "ffmpeg") -> np.ndarray:
    """Shorten audio by factor (1.2 means 20% faster), keeping pitch."""
    if factor <= 1.0005 or not len(audio):
        return audio.astype(np.float32)
    channels = 1 if audio.ndim == 1 else audio.shape[1]
    try:
        import python_stretch as ps

        stretcher = ps.Signalsmith.Stretch()
        stretcher.preset(channels, sr)
        stretcher.timeFactor = factor
        inp = audio.astype(np.float32)[np.newaxis, :] if audio.ndim == 1 else audio.astype(np.float32).T
        out = stretcher.process(inp)
        res = np.asarray(out, dtype=np.float32)
        return res.reshape(-1) if audio.ndim == 1 else res.T
    except ImportError:
        return _atempo(audio, sr, factor, ffmpeg_bin=ffmpeg_bin, channels=channels)


def _atempo(audio: np.ndarray, sr: int, factor: float, ffmpeg_bin: str, channels: int) -> np.ndarray:
    # Chain atempo filters if factor ever exceeds 2.0 (ffmpeg limit per instance).
    parts = []
    remaining = float(factor)
    while remaining > 2.0:
        parts.append("atempo=2.0")
        remaining /= 2.0
    parts.append(f"atempo={remaining:.4f}")
    cmd = [
        ffmpeg_bin,
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "f32le",
        "-ar",
        str(sr),
        "-ac",
        str(channels),
        "-i",
        "-",
        "-filter:a",
        ",".join(parts),
        "-f",
        "f32le",
        "-ar",
        str(sr),
        "-ac",
        str(channels),
        "-",
    ]
    result = subprocess.run(cmd, input=audio.astype(np.float32).tobytes(), capture_output=True, check=True)
    out = np.frombuffer(result.stdout, dtype=np.float32).copy()
    return out if channels == 1 else out.reshape(-1, channels)


def main() -> None:
    parser = argparse.ArgumentParser(description="Trim long inner pauses and optionally time-fit audio into a slot.")
    parser.add_argument("--in", dest="in_path", required=True)
    parser.add_argument("--out", dest="out_path", required=True)
    parser.add_argument("--slot", type=float, default=0.0, help="Target max duration in seconds (0 = tidy only).")
    parser.add_argument("--max-pause", type=float, default=MAX_PAUSE_SECONDS)
    parser.add_argument("--max-factor", type=float, default=TIGHT_MAX)
    parser.add_argument("--ffmpeg", default="ffmpeg")
    args = parser.parse_args()

    audio, sr = sf.read(args.in_path, dtype="float32", always_2d=False)
    raw_sec = float(len(audio)) / float(sr) if sr else 0.0
    tidied = tidy(audio, sr, max_pause=args.max_pause)
    if not len(tidied):
        tidied = audio
    tidied_sec = float(len(tidied)) / float(sr) if sr else 0.0

    if args.slot and args.slot > 0:
        ratio = tidied_sec / args.slot
        factor = needed_factor(ratio, max_factor=args.max_factor)
        status = classify(ratio)
    else:
        ratio = 1.0
        factor = 1.0
        status = "tidy"

    final_audio = stretch(tidied, sr, factor, ffmpeg_bin=args.ffmpeg) if factor > 1.0005 else tidied
    sf.write(args.out_path, final_audio, sr, subtype="PCM_16")
    final_sec = float(len(final_audio)) / float(sr) if sr else 0.0

    print(json.dumps({
        "ok": True,
        "status": status,
        "rawSec": round(raw_sec, 4),
        "tidiedSec": round(tidied_sec, 4),
        "finalSec": round(final_sec, 4),
        "slotSec": round(args.slot, 4) if args.slot else None,
        "ratio": round(ratio, 4),
        "factor": round(factor, 4),
    }, ensure_ascii=False))


if __name__ == "__main__":
    main()
