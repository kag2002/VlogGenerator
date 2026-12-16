import argparse
import json
import sys
from faster_whisper import WhisperModel


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", default="small")
    parser.add_argument("--language", default="vi")
    parser.add_argument("wav_path")
    args = parser.parse_args()

    model = WhisperModel(args.model, device="cpu", compute_type="int8")
    segments, info = model.transcribe(
        args.wav_path,
        language=args.language,
        word_timestamps=True,
        vad_filter=False,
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

    print(json.dumps({
        "text": " ".join(texts).strip(),
        "duration": round(float(info.duration), 3),
        "language": info.language,
        "words": words,
    }, ensure_ascii=False))


if __name__ == "__main__":
    main()
