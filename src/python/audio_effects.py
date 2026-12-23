"""Post-processing DSP effects engine for Vlog Studio (ported from Voicebox, MIT).

Uses Spotify's pedalboard library to apply a JSON-serializable effects chain
to narration WAV files (either full master voice.wav or individual cue takes).
"""

from __future__ import annotations

import argparse
import json
import sys
from typing import Any

import numpy as np
import soundfile as sf
from pedalboard import (
    Chorus,
    Compressor,
    Delay,
    Gain,
    HighpassFilter,
    LowpassFilter,
    Pedalboard,
    PitchShift,
    Reverb,
)

EFFECT_REGISTRY: dict[str, dict[str, Any]] = {
    "chorus": {
        "cls": Chorus,
        "params": {
            "rate_hz": {"default": 1.0, "min": 0.01, "max": 20.0},
            "depth": {"default": 0.5, "min": 0.0, "max": 1.0},
            "feedback": {"default": 0.0, "min": 0.0, "max": 0.95},
            "centre_delay_ms": {"default": 7.0, "min": 0.5, "max": 50.0},
            "mix": {"default": 0.5, "min": 0.0, "max": 1.0},
        },
    },
    "reverb": {
        "cls": Reverb,
        "params": {
            "room_size": {"default": 0.5, "min": 0.0, "max": 1.0},
            "damping": {"default": 0.5, "min": 0.0, "max": 1.0},
            "wet_level": {"default": 0.33, "min": 0.0, "max": 1.0},
            "dry_level": {"default": 0.4, "min": 0.0, "max": 1.0},
            "width": {"default": 1.0, "min": 0.0, "max": 1.0},
        },
    },
    "delay": {
        "cls": Delay,
        "params": {
            "delay_seconds": {"default": 0.3, "min": 0.01, "max": 2.0},
            "feedback": {"default": 0.3, "min": 0.0, "max": 0.95},
            "mix": {"default": 0.3, "min": 0.0, "max": 1.0},
        },
    },
    "compressor": {
        "cls": Compressor,
        "params": {
            "threshold_db": {"default": -20.0, "min": -60.0, "max": 0.0},
            "ratio": {"default": 4.0, "min": 1.0, "max": 20.0},
            "attack_ms": {"default": 10.0, "min": 0.1, "max": 100.0},
            "release_ms": {"default": 100.0, "min": 10.0, "max": 1000.0},
        },
    },
    "gain": {
        "cls": Gain,
        "params": {
            "gain_db": {"default": 0.0, "min": -40.0, "max": 40.0},
        },
    },
    "highpass": {
        "cls": HighpassFilter,
        "params": {
            "cutoff_frequency_hz": {"default": 80.0, "min": 20.0, "max": 8000.0},
        },
    },
    "lowpass": {
        "cls": LowpassFilter,
        "params": {
            "cutoff_frequency_hz": {"default": 8000.0, "min": 200.0, "max": 20000.0},
        },
    },
    "pitch_shift": {
        "cls": PitchShift,
        "params": {
            "semitones": {"default": 0.0, "min": -12.0, "max": 12.0},
        },
    },
}

BUILTIN_PRESETS: dict[str, dict[str, Any]] = {
    "vlog_clean": {
        "name": "Vlog Clean",
        "description": "High-pass 80 Hz + light compression for clear, consistent vlog narration",
        "effects_chain": [
            {"type": "highpass", "enabled": True, "params": {"cutoff_frequency_hz": 80.0}},
            {
                "type": "compressor",
                "enabled": True,
                "params": {"threshold_db": -18.0, "ratio": 3.0, "attack_ms": 8.0, "release_ms": 110.0},
            },
            {"type": "gain", "enabled": True, "params": {"gain_db": 1.0}},
        ],
    },
    "warm_story": {
        "name": "Warm Story",
        "description": "Gentle warmth with soft high roll-off and smooth dynamics",
        "effects_chain": [
            {"type": "highpass", "enabled": True, "params": {"cutoff_frequency_hz": 70.0}},
            {"type": "lowpass", "enabled": True, "params": {"cutoff_frequency_hz": 11000.0}},
            {
                "type": "compressor",
                "enabled": True,
                "params": {"threshold_db": -20.0, "ratio": 2.5, "attack_ms": 12.0, "release_ms": 150.0},
            },
        ],
    },
    "radio": {
        "name": "Radio",
        "description": "AM-radio band-pass voice for flashbacks or punchlines",
        "effects_chain": [
            {"type": "highpass", "enabled": True, "params": {"cutoff_frequency_hz": 300.0}},
            {"type": "lowpass", "enabled": True, "params": {"cutoff_frequency_hz": 3500.0}},
            {
                "type": "compressor",
                "enabled": True,
                "params": {"threshold_db": -15.0, "ratio": 6.0, "attack_ms": 5.0, "release_ms": 50.0},
            },
            {"type": "gain", "enabled": True, "params": {"gain_db": 4.0}},
        ],
    },
    "echo_chamber": {
        "name": "Echo Chamber",
        "description": "Spacious reverb with trailing echo",
        "effects_chain": [
            {
                "type": "reverb",
                "enabled": True,
                "params": {"room_size": 0.8, "damping": 0.35, "wet_level": 0.35, "dry_level": 0.65, "width": 1.0},
            },
            {"type": "delay", "enabled": True, "params": {"delay_seconds": 0.25, "feedback": 0.28, "mix": 0.18}},
        ],
    },
    "deep_voice": {
        "name": "Deep Voice",
        "description": "Lower pitch with added warmth",
        "effects_chain": [
            {"type": "pitch_shift", "enabled": True, "params": {"semitones": -3.0}},
            {"type": "lowpass", "enabled": True, "params": {"cutoff_frequency_hz": 6000.0}},
            {
                "type": "compressor",
                "enabled": True,
                "params": {"threshold_db": -18.0, "ratio": 3.0, "attack_ms": 10.0, "release_ms": 150.0},
            },
        ],
    },
    "robotic": {
        "name": "Robotic",
        "description": "Metallic flanger-style modulation",
        "effects_chain": [
            {
                "type": "chorus",
                "enabled": True,
                "params": {"rate_hz": 0.2, "depth": 1.0, "feedback": 0.35, "centre_delay_ms": 7.0, "mix": 0.5},
            },
        ],
    },
}


def validate_effects_chain(effects_chain: list[dict[str, Any]]) -> str | None:
    if not isinstance(effects_chain, list):
        return "effects_chain must be a list"
    for i, effect in enumerate(effects_chain):
        if not isinstance(effect, dict):
            return f"Effect at index {i} must be a dict"
        effect_type = effect.get("type")
        if effect_type not in EFFECT_REGISTRY:
            return f"Unknown effect type '{effect_type}' at index {i}. Available: {list(EFFECT_REGISTRY.keys())}"
        params = effect.get("params", {})
        if not isinstance(params, dict):
            return f"Effect '{effect_type}' at index {i}: params must be a dict"
        registry = EFFECT_REGISTRY[effect_type]
        for param_name, value in params.items():
            if param_name not in registry["params"]:
                return f"Effect '{effect_type}' at index {i}: unknown param '{param_name}'"
            pdef = registry["params"][param_name]
            if not isinstance(value, (int, float)) or isinstance(value, bool):
                return f"Effect '{effect_type}' at index {i}: param '{param_name}' must be a number"
            if value < pdef["min"] or value > pdef["max"]:
                return (
                    f"Effect '{effect_type}' at index {i}: param '{param_name}' "
                    f"must be between {pdef['min']} and {pdef['max']} (got {value})"
                )
    return None


def build_pedalboard(effects_chain: list[dict[str, Any]]) -> Pedalboard:
    plugins = []
    for effect in effects_chain:
        if not effect.get("enabled", True):
            continue
        registry = EFFECT_REGISTRY[effect["type"]]
        params = {
            pname: effect.get("params", {}).get(pname, pdef["default"])
            for pname, pdef in registry["params"].items()
        }
        plugins.append(registry["cls"](**params))
    return Pedalboard(plugins)


def apply_effects(audio: np.ndarray, sample_rate: int, effects_chain: list[dict[str, Any]]) -> np.ndarray:
    if not effects_chain:
        return audio.astype(np.float32)
    board = build_pedalboard(effects_chain)
    audio_2d = audio[np.newaxis, :] if audio.ndim == 1 else audio.T
    processed = board(audio_2d.astype(np.float32), sample_rate)
    out = processed[0] if audio.ndim == 1 else processed.T
    return np.clip(out, -0.99, 0.99).astype(np.float32)


def main() -> None:
    parser = argparse.ArgumentParser(description="Apply pedalboard effects chain to WAV audio.")
    parser.add_argument("--list-presets", action="store_true")
    parser.add_argument("--in", dest="in_path")
    parser.add_argument("--out", dest="out_path")
    parser.add_argument("--preset", default="vlog_clean")
    parser.add_argument("--chain-json", default="")
    args = parser.parse_args()

    if args.list_presets:
        print(json.dumps(BUILTIN_PRESETS, ensure_ascii=False, indent=2))
        return

    if not args.in_path or not args.out_path:
        parser.error("--in and --out are required unless --list-presets is passed")

    if args.chain_json:
        chain = json.loads(args.chain_json)
    elif args.preset == "none":
        chain = []
    elif args.preset in BUILTIN_PRESETS:
        chain = BUILTIN_PRESETS[args.preset]["effects_chain"]
    else:
        print(f"Unknown preset '{args.preset}'. Available: none, {', '.join(BUILTIN_PRESETS.keys())}", file=sys.stderr)
        sys.exit(2)

    err = validate_effects_chain(chain)
    if err:
        print(f"Invalid effects chain: {err}", file=sys.stderr)
        sys.exit(2)

    audio, sr = sf.read(args.in_path, dtype="float32", always_2d=False)
    processed = apply_effects(audio, sr, chain)
    sf.write(args.out_path, processed, sr, subtype="PCM_16")
    print(json.dumps({
        "ok": True,
        "preset": None if args.chain_json else args.preset,
        "effects": len([e for e in chain if e.get("enabled", True)]),
        "sampleRate": sr,
        "durationSec": round(float(len(processed)) / float(sr), 4),
    }, ensure_ascii=False))


if __name__ == "__main__":
    main()
