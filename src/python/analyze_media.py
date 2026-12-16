import json
import sys
import cv2
import numpy as np
from scenedetect import detect, ContentDetector


def dhash(img, hash_size=8):
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    resized = cv2.resize(gray, (hash_size + 1, hash_size))
    diff = resized[:, 1:] > resized[:, :-1]
    return int("".join("1" if v else "0" for v in diff.flatten()), 2)


def sharpness_score(img):
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    lap = cv2.Laplacian(gray, cv2.CV_64F).var()
    return float(min(1.0, max(0.2, lap / 300.0)))


def main():
    items = json.loads(sys.stdin.read() or "[]")
    out = {}
    seen_hashes = []

    for it in items:
        mid = it["id"]
        path = it["path"]
        mtype = it["type"]
        try:
            if mtype == "image":
                img = cv2.imread(path)
                if img is None:
                    out[mid] = {"quality": 0.5}
                    continue
                q = sharpness_score(img)
                h = dhash(img)
                dup = None
                for prev_id, prev_h in seen_hashes:
                    if bin(h ^ prev_h).count("1") <= 5:
                        dup = prev_id
                        break
                if dup is None:
                    seen_hashes.append((mid, h))
                out[mid] = {"quality": round(q, 2), "duplicateOf": dup}
            else:
                dur = float(it.get("duration") or 0)
                scenes = []
                if dur > 4.0:
                    try:
                        scene_list = detect(path, ContentDetector(threshold=27.0))
                        scenes = [[s[0].get_seconds(), s[1].get_seconds()] for s in scene_list]
                    except Exception:
                        scenes = []
                if not scenes and dur > 0:
                    scenes = [[0.0, dur]]
                out[mid] = {"quality": 0.8, "scenes": scenes, "speech": False}
        except Exception:
            out[mid] = {"quality": 0.7}

    print(json.dumps(out))


if __name__ == "__main__":
    main()
