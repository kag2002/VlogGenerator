import argparse
import json
import wave
import numpy as np
from faster_whisper import WhisperModel


def load_wav_16k(wav_path: str) -> np.ndarray:
    with wave.open(wav_path, "rb") as wf:
        sr = wf.getframerate()
        nch = wf.getnchannels()
        sw = wf.getsampwidth()
        raw = wf.readframes(wf.getnframes())

    if sw == 2:
        audio = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    elif sw == 4:
        audio = np.frombuffer(raw, dtype=np.int32).astype(np.float32) / 2147483648.0
    else:
        raise ValueError(f"Unsupported sample width: {sw}")

    if nch > 1:
        audio = audio.reshape(-1, nch).mean(axis=1)

    if sr != 16000 and len(audio) > 0:
        target_len = int(round(len(audio) * 16000.0 / sr))
        x_old = np.linspace(0.0, 1.0, len(audio), endpoint=False)
        x_new = np.linspace(0.0, 1.0, target_len, endpoint=False)
        audio = np.interp(x_new, x_old, audio).astype(np.float32)

    return audio


def transcribe_one(model: WhisperModel, wav_path: str, language: str):
    audio = load_wav_16k(wav_path)
    duration = round(len(audio) / 16000.0, 3)
    segments, info = model.transcribe(
        audio,
        language=language,
        word_timestamps=True,
        vad_filter=False,
        beam_size=5,
    )
    words = []
    texts = []
    for seg in segments:
        texts.append(seg.text.strip())
        if seg.words:
            for w in seg.words:
                words.append({
                    "word": w.word.strip(),
                    "start": round(float(w.start), 3),
                    "end": round(float(w.end), 3),
                })
    return {
        "text": " ".join(texts).strip(),
        "duration": duration,
        "language": info.language,
        "words": words,
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", default="small")
    parser.add_argument("--language", default="vi")
    parser.add_argument("--batch", action="store_true", help="Read JSON list of wav paths from stdin")
    parser.add_argument("wav_path", nargs="?")
    args = parser.parse_args()

    model = WhisperModel(args.model, device="cpu", compute_type="int8")

    if args.batch:
        import sys
        paths = json.loads(sys.stdin.read() or "[]")
        out = {}
        for p in paths:
            out[p] = transcribe_one(model, p, args.language)
        print(json.dumps(out, ensure_ascii=False))
    else:
        if not args.wav_path:
            raise SystemExit("wav_path required")
        print(json.dumps(transcribe_one(model, args.wav_path, args.language), ensure_ascii=False))


if __name__ == "__main__":
    main()
