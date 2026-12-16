import argparse
import os
import wave
import numpy as np


def midi_to_freq(m: float) -> float:
    return 440.0 * (2.0 ** ((m - 69.0) / 12.0))


def rhodes_note(freq: float, dur: float, sr: int, vel: float = 0.5) -> np.ndarray:
    n = int(dur * sr)
    t = np.arange(n, dtype=np.float32) / sr
    # Warm electric piano (fundamental + gentle 2nd/3rd harmonics + subtle bell tine)
    env = (1.0 - np.exp(-t * 95.0)) * np.exp(-t * 2.1)
    tine_env = np.exp(-t * 18.0)
    sig = (
        1.00 * np.sin(2.0 * np.pi * freq * t)
        + 0.24 * np.sin(2.0 * np.pi * freq * 2.0 * t) * np.exp(-t * 3.0)
        + 0.08 * np.sin(2.0 * np.pi * freq * 3.0 * t) * np.exp(-t * 5.0)
        + 0.10 * np.sin(2.0 * np.pi * freq * 4.0 * t) * tine_env
    )
    return (sig * env * vel).astype(np.float32)


def pluck_note(freq: float, dur: float, sr: int, vel: float = 0.35) -> np.ndarray:
    n = int(dur * sr)
    t = np.arange(n, dtype=np.float32) / sr
    env = (1.0 - np.exp(-t * 140.0)) * np.exp(-t * 6.5)
    sig = (
        0.85 * np.sin(2.0 * np.pi * freq * t)
        + 0.35 * np.sin(2.0 * np.pi * freq * 2.0 * t) * np.exp(-t * 10.0)
        + 0.12 * np.sin(2.0 * np.pi * freq * 3.0 * t) * np.exp(-t * 16.0)
    )
    return (sig * env * vel).astype(np.float32)


def bass_note(freq: float, dur: float, sr: int, vel: float = 0.45) -> np.ndarray:
    n = int(dur * sr)
    t = np.arange(n, dtype=np.float32) / sr
    env = (1.0 - np.exp(-t * 60.0)) * np.exp(-t * 2.4)
    sig = 0.88 * np.sin(2.0 * np.pi * freq * t) + 0.18 * np.sin(2.0 * np.pi * freq * 2.0 * t)
    return (sig * env * vel).astype(np.float32)


def soft_kick(sr: int, vel: float = 0.42) -> np.ndarray:
    dur = 0.22
    n = int(dur * sr)
    t = np.arange(n, dtype=np.float32) / sr
    freq = 48.0 + 75.0 * np.exp(-t * 36.0)
    phase = 2.0 * np.pi * np.cumsum(freq) / sr
    env = np.exp(-t * 16.0)
    return (np.sin(phase) * env * vel).astype(np.float32)


def soft_snap(sr: int, rng: np.random.Generator, vel: float = 0.16) -> np.ndarray:
    dur = 0.09
    n = int(dur * sr)
    t = np.arange(n, dtype=np.float32) / sr
    noise = rng.standard_normal(n).astype(np.float32)
    # Gentle band-feel via simple difference + tone body
    filt = np.convolve(noise, [0.25, -0.5, 0.25], mode="same")
    body = 0.35 * np.sin(2.0 * np.pi * 1200.0 * t) * np.exp(-t * 45.0)
    env = np.exp(-t * 38.0)
    return ((filt * 0.8 + body) * env * vel).astype(np.float32)


def soft_shaker(sr: int, rng: np.random.Generator, vel: float = 0.05) -> np.ndarray:
    dur = 0.05
    n = int(dur * sr)
    t = np.arange(n, dtype=np.float32) / sr
    noise = rng.standard_normal(n).astype(np.float32)
    hp = np.diff(noise, prepend=0.0)
    env = np.sin(np.pi * t / dur) ** 2
    return (hp * env * vel).astype(np.float32)


def add_stereo(buf_l, buf_r, sig, start_idx, pan=0.0):
    end_idx = min(len(buf_l), start_idx + len(sig))
    if start_idx >= len(buf_l) or end_idx <= start_idx:
        return
    seg = sig[: end_idx - start_idx]
    gl = np.sqrt(0.5 * (1.0 - pan))
    gr = np.sqrt(0.5 * (1.0 + pan))
    buf_l[start_idx:end_idx] += seg * gl
    buf_r[start_idx:end_idx] += seg * gr


def generate_bgm(out_path: str, bars: int = 16, bpm: float = 104.0, sr: int = 48000):
    rng = np.random.default_rng(2026)
    beat_sec = 60.0 / bpm
    bar_sec = beat_sec * 4.0
    total_sec = bars * bar_sec
    total_samples = int(round(total_sec * sr))

    left = np.zeros(total_samples, dtype=np.float32)
    right = np.zeros(total_samples, dtype=np.float32)

    # Cheerful indie vlog progression: Cmaj7 -> G6 -> Am7 -> Fmaj7
    progression = [
        (48, [60, 64, 67, 71], [76, 79, 76, 74, 72, 74, 76, 79]),  # Cmaj7
        (43, [59, 62, 64, 67], [74, 76, 79, 76, 74, 71, 74, 76]),  # G6
        (45, [60, 64, 67, 69], [72, 76, 79, 81, 79, 76, 74, 72]),  # Am7
        (41, [57, 60, 64, 67], [72, 74, 76, 79, 76, 74, 72, 69]),  # Fmaj7
    ]

    kick = soft_kick(sr)
    for bar in range(bars):
        bass_m, chord_ms, mel_ms = progression[bar % len(progression)]
        bar_start = bar * bar_sec

        # Warm electric piano chords on beat 1 and syncopated 2.5
        for beat_off, vel, dur_b in [(0.0, 0.22, 2.3), (2.5, 0.16, 1.5)]:
            st = int((bar_start + beat_off * beat_sec) * sr)
            for idx, m in enumerate(chord_ms):
                pan = -0.25 + 0.16 * idx
                add_stereo(left, right, rhodes_note(midi_to_freq(m), dur_b * beat_sec, sr, vel), st, pan=pan)

        # Warm bouncy bass on beat 1, 2.5, 3.5
        for beat_off, m_off, vel in [(0.0, 0, 0.34), (2.5, 0, 0.26), (3.5, 7, 0.22)]:
            st = int((bar_start + beat_off * beat_sec) * sr)
            add_stereo(left, right, bass_note(midi_to_freq(bass_m + m_off), 0.9 * beat_sec, sr, vel), st, pan=0.0)

        # Playful acoustic pluck melody (gentle, sparse, varies slightly on second half)
        step_pattern = [0, 2, 3, 5, 6] if (bar % 2 == 0) else [0, 1, 3, 4, 6, 7]
        for step in step_pattern:
            m = mel_ms[step] + (12 if bar >= 8 and step == 6 else 0)
            st = int((bar_start + step * 0.5 * beat_sec) * sr)
            pan = 0.22 if step % 2 == 0 else -0.22
            add_stereo(left, right, pluck_note(midi_to_freq(m), 0.65 * beat_sec, sr, 0.15), st, pan=pan)

        # Soft lo-fi groove: kick on 1 & 3, gentle snap on 2 & 4, light 8th shaker
        for b in [0.0, 2.0, 2.75]:
            add_stereo(left, right, kick, int((bar_start + b * beat_sec) * sr), pan=0.0)
        for b in [1.0, 3.0]:
            add_stereo(left, right, soft_snap(sr, rng), int((bar_start + b * beat_sec) * sr), pan=0.08)
        for step in range(8):
            vel = 0.045 if step % 2 == 0 else 0.025
            add_stereo(left, right, soft_shaker(sr, rng, vel), int((bar_start + step * 0.5 * beat_sec) * sr), pan=-0.12)

    # Gentle stereo glue & normalize peak to -3 dBFS
    peak = max(float(np.max(np.abs(left))), float(np.max(np.abs(right))), 1e-6)
    gain = 0.70 / peak
    left = np.tanh(left * gain * 1.05) * 0.95
    right = np.tanh(right * gain * 1.05) * 0.95

    stereo = np.stack([left, right], axis=1)
    pcm = np.clip(stereo * 32767.0, -32768, 32767).astype(np.int16)

    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    with wave.open(out_path, "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(pcm.tobytes())
    print(f"Generated cheerful vlog BGM: {out_path} ({total_sec:.1f}s @ {bpm} BPM)")


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--out", required=True)
    p.add_argument("--bars", type=int, default=16)
    p.add_argument("--bpm", type=float, default=104.0)
    args = p.parse_args()
    generate_bgm(args.out, bars=args.bars, bpm=args.bpm)
