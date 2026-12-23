"""Optional vocal/background stem separator using UVR-MDX-NET-Voc_FT.onnx (ported from Voicebox, MIT).

Opt-in helper for noisy natural-audio (nat) clips: separates spoken/crowd vocals
from ambience/music without modifying source media. Never downloads models
automatically; pass --model pointing to a local UVR-MDX-NET-Voc_FT.onnx file.

Optional dependencies:
  uv pip install --python vlog/.venv/bin/python onnxruntime torch
"""

from __future__ import annotations

import argparse
import gc
import json
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np
import soundfile as sf

MODEL_RATE = 44100
N_FFT = 7680
HOP = 1024
DIM_F = 3072
DIM_T = 256
COMPENSATE = 1.021
CHUNK = HOP * (DIM_T - 1)
TRIM = N_FFT // 2
GEN = CHUNK - 2 * TRIM


class MDXSeparator:
    def __init__(self, model_path: Path, threads: int | None = None):
        try:
            import onnxruntime as ort
            import torch
        except ImportError as exc:
            raise RuntimeError(
                "Missing optional dependencies for stem separation. Install with: "
                "uv pip install --python vlog/.venv/bin/python onnxruntime torch"
            ) from exc

        options = ort.SessionOptions()
        if threads:
            options.intra_op_num_threads = threads
        providers = [p for p in ("CUDAExecutionProvider", "CoreMLExecutionProvider") if p in ort.get_available_providers()]
        self.session = ort.InferenceSession(str(model_path), options, providers=[*providers, "CPUExecutionProvider"])
        self.input_name = self.session.get_inputs()[0].name
        self.window = torch.hann_window(N_FFT, periodic=True)
        self.n_bins = N_FFT // 2 + 1
        self._torch = torch

    def _stft(self, waves: np.ndarray) -> np.ndarray:
        torch = self._torch
        x = torch.from_numpy(waves.reshape(-1, CHUNK))
        spec = torch.stft(x, N_FFT, hop_length=HOP, window=self.window, center=True, return_complex=True)
        spec = torch.view_as_real(spec).permute(0, 3, 1, 2)
        spec = spec.reshape(-1, 2, 2, self.n_bins, DIM_T).reshape(-1, 4, self.n_bins, DIM_T)
        return spec[:, :, :DIM_F].contiguous().numpy()

    def _istft(self, spec: np.ndarray) -> np.ndarray:
        torch = self._torch
        x = torch.from_numpy(spec)
        batch = x.shape[0]
        pad = torch.zeros(batch, 4, self.n_bins - DIM_F, DIM_T)
        x = torch.cat([x, pad], dim=2)
        x = x.reshape(-1, 2, 2, self.n_bins, DIM_T).reshape(-1, 2, self.n_bins, DIM_T)
        x = torch.view_as_complex(x.permute(0, 2, 3, 1).contiguous())
        waves = torch.istft(x, N_FFT, hop_length=HOP, window=self.window, center=True, length=CHUNK)
        return waves.reshape(-1, 2, CHUNK).numpy()

    def vocals(self, chunk: np.ndarray) -> np.ndarray:
        spec = self._stft(chunk[np.newaxis].astype(np.float32))
        predicted = self.session.run(None, {self.input_name: spec})[0]
        return self._istft(predicted)[0] * COMPENSATE


def separate_file(model_path: Path, mix_path: Path, vocals_path: Path, background_path: Path) -> None:
    separator = MDXSeparator(model_path)
    info = sf.info(str(mix_path))
    total = info.frames
    v_tmp = vocals_path.with_suffix(".tmp.wav")
    b_tmp = background_path.with_suffix(".tmp.wav")
    try:
        with sf.SoundFile(str(mix_path)) as mix, \
                sf.SoundFile(str(v_tmp), "w", MODEL_RATE, 2, "FLOAT", format="WAV") as v_out, \
                sf.SoundFile(str(b_tmp), "w", MODEL_RATE, 2, "FLOAT", format="WAV") as b_out:
            buffer = np.zeros((2, TRIM), dtype=np.float32)
            done = 0
            eof = False
            while done < total:
                need = CHUNK - buffer.shape[1]
                if need > 0 and not eof:
                    block = mix.read(need, dtype="float32", always_2d=True).T
                    if block.shape[1] < need:
                        eof = True
                    buffer = np.concatenate([buffer, block], axis=1)
                if buffer.shape[1] < CHUNK:
                    buffer = np.pad(buffer, ((0, 0), (0, CHUNK - buffer.shape[1])))
                chunk = buffer[:, :CHUNK]
                voc = separator.vocals(chunk)
                keep = min(GEN, total - done)
                centre_mix = chunk[:, TRIM : TRIM + keep]
                centre_voc = voc[:, TRIM : TRIM + keep]
                v_out.write(centre_voc.T)
                b_out.write((centre_mix - centre_voc).T)
                done += keep
                buffer = buffer[:, GEN:]
        v_tmp.replace(vocals_path)
        b_tmp.replace(background_path)
    finally:
        v_tmp.unlink(missing_ok=True)
        b_tmp.unlink(missing_ok=True)
        del separator
        gc.collect()


def main() -> None:
    parser = argparse.ArgumentParser(description="Separate vocals and background stems using UVR-MDX-NET-Voc_FT.onnx.")
    parser.add_argument("--model", required=True, help="Path to local UVR-MDX-NET-Voc_FT.onnx")
    parser.add_argument("--in", dest="in_path", required=True, help="Input audio/video path")
    parser.add_argument("--vocals", required=True, help="Output vocals WAV path")
    parser.add_argument("--background", required=True, help="Output background WAV path")
    parser.add_argument("--ffmpeg", default="ffmpeg")
    args = parser.parse_args()

    model_path = Path(args.model)
    if not model_path.is_file():
        print(f"Model file not found: {model_path}", file=sys.stderr)
        sys.exit(2)

    vocals_path = Path(args.vocals)
    background_path = Path(args.background)
    vocals_path.parent.mkdir(parents=True, exist_ok=True)
    background_path.parent.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory() as td:
        mix_path = Path(td) / "mix44.wav"
        subprocess.run(
            [args.ffmpeg, "-y", "-hide_banner", "-loglevel", "error", "-i", args.in_path,
             "-ar", str(MODEL_RATE), "-ac", "2", "-c:a", "pcm_f32le", str(mix_path)],
            check=True,
        )
        separate_file(model_path, mix_path, vocals_path, background_path)

    print(json.dumps({
        "ok": True,
        "vocals": str(vocals_path),
        "background": str(background_path),
    }, ensure_ascii=False))


if __name__ == "__main__":
    main()
