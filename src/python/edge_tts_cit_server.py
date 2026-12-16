import argparse
import asyncio
import http.server
import json
import os
import socketserver
import subprocess
import tempfile
import time
import wave
import edge_tts

VOICES = [
    {"voice_id": "Hoài My (Nữ - Trẻ trung tinh nghịch)", "edge_voice": "vi-VN-HoaiMyNeural", "rate": "+7%", "pitch": "+10Hz"},
    {"voice_id": "Hoài My (Nữ - Vui tươi)", "edge_voice": "vi-VN-HoaiMyNeural", "rate": "+5%", "pitch": "+2Hz"},
    {"voice_id": "Hoài My (Nữ - Tự nhiên)", "edge_voice": "vi-VN-HoaiMyNeural", "rate": "+2%", "pitch": "+0Hz"},
    {"voice_id": "Nam Minh (Nam - Tự nhiên)", "edge_voice": "vi-VN-NamMinhNeural", "rate": "+3%", "pitch": "+0Hz"},
]
VOICE_MAP = {v["voice_id"]: v for v in VOICES}


def synthesize_wav(text: str, voice_id: str, speed: float, ffmpeg_bin: str, sample_rate: int = 24000, pitch_override: str = None):
    cfg = VOICE_MAP.get(voice_id)
    if not cfg:
        return None, f"Voice not found: {voice_id}"

    # Combine base rate and base pitch with requested speed/pitch overrides
    base_pct = int(cfg["rate"].replace("%", "").replace("+", ""))
    delta_pct = int(round((speed - 1.0) * 100))
    total_pct = max(-30, min(40, base_pct + delta_pct))
    rate_str = f"{total_pct:+d}%"

    base_hz = int(cfg["pitch"].replace("Hz", "").replace("+", ""))
    if pitch_override:
        ov_hz = int(str(pitch_override).replace("Hz", "").replace("+", ""))
        pitch_str = f"{max(-15, min(25, base_hz + ov_hz)):+d}Hz"
    else:
        pitch_str = cfg["pitch"]

    with tempfile.TemporaryDirectory() as td:
        mp3_path = os.path.join(td, "out.mp3")
        wav_path = os.path.join(td, "out.wav")

        async def _gen():
            comm = edge_tts.Communicate(text, voice=cfg["edge_voice"], rate=rate_str, pitch=pitch_str)
            await comm.save(mp3_path)

        last_err = None
        for attempt in range(4):
            try:
                asyncio.run(_gen())
                if os.path.exists(mp3_path) and os.path.getsize(mp3_path) > 200:
                    last_err = None
                    break
            except Exception as exc:
                last_err = str(exc)
                time.sleep(1.5 * (attempt + 1))
        if last_err:
            return None, f"TRANSIENT:{last_err}"

        # Convert to clean mono PCM WAV at target sample rate, gently trimming leading/trailing dead silence
        subprocess.run(
            [
                ffmpeg_bin, "-y", "-i", mp3_path,
                "-af", "silenceremove=start_periods=1:start_silence=0.05:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_silence=0.08:start_threshold=-45dB,areverse",
                "-ar", str(sample_rate), "-ac", "1", "-c:a", "pcm_s16le",
                wav_path,
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )

        with wave.open(wav_path, "rb") as wf:
            dur = wf.getnframes() / float(wf.getframerate())
        with open(wav_path, "rb") as f:
            wav_bytes = f.read()

    return (wav_bytes, dur, sample_rate), None


def make_handler(ffmpeg_bin: str):
    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, fmt, *args):
            pass

        def _send_json(self, code, obj):
            body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            if self.path == "/health":
                self._send_json(200, {
                    "status": "ok",
                    "engine": "edge-tts-neural (CIT-compatible bridge)",
                    "sample_rate": 24000,
                    "languages": ["vi"],
                    "supports_emotions": False,
                })
                return
            if self.path == "/voices":
                self._send_json(200, [{"voice_id": v["voice_id"], "language": "vi"} for v in VOICES])
                return
            self.send_response(404)
            self.end_headers()

        def do_POST(self):
            if self.path != "/api/tts/generate":
                self.send_response(404)
                self.end_headers()
                return
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length)
            req = json.loads(raw.decode("utf-8"))
            text = str(req.get("text", "")).strip()
            voice_id = str(req.get("voice_id", ""))
            speed = float(req.get("speed", 1.0))
            pitch = req.get("pitch")

            res, err = synthesize_wav(text, voice_id, speed, ffmpeg_bin, pitch_override=pitch)
            if err:
                status = 503 if err.startswith("TRANSIENT:") else 400
                body = err.encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "text/plain; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return

            wav_bytes, dur, sr = res
            self.send_response(200)
            self.send_header("Content-Type", "audio/wav")
            self.send_header("Content-Length", str(len(wav_bytes)))
            self.send_header("X-Duration-Seconds", f"{dur:.3f}")
            self.send_header("X-Sample-Rate", str(sr))
            self.send_header("X-AI-Generated", "true")
            self.end_headers()
            self.wfile.write(wav_bytes)

    return Handler


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8001)
    parser.add_argument("--ffmpeg", required=True)
    args = parser.parse_args()

    socketserver.TCPServer.allow_reuse_address = True
    with socketserver.TCPServer(("127.0.0.1", args.port), make_handler(args.ffmpeg)) as httpd:
        print(f"Edge-TTS CIT-compatible bridge listening on http://127.0.0.1:{args.port}", flush=True)
        httpd.serve_forever()


if __name__ == "__main__":
    main()
