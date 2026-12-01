"""
Generates the original playable demo audio (public/demo/sa-umaga-demo.wav) and
the line-timed sample recording (samples/evening-rain-sample.wav) with vocals
aligned to the exact millisecond timestamps in the transcripts.

Uses Windows SAPI (System.Speech.Synthesis) when available for clear, intelligible
spoken/sung vocals, and mixes them over an original warm chord backing track.
Falls back to a deterministic formant vocal synthesizer if SAPI is unavailable.
"""

from __future__ import annotations

import math
import os
import struct
import subprocess
import tempfile
import wave
from pathlib import Path

SAMPLE_RATE = 22050

DEMO_DURATION_MS = 38000
DEMO_WORDS = [
    # Line 1: 1200..4600 "Pakinggan ang himig ng bagong araw."
    ("Pakinggan", 1200, 1950),
    ("ang", 2000, 2350),
    ("himig", 2400, 2950),
    ("ng", 3000, 3260),
    ("bagong", 3300, 3950),
    ("araw", 4000, 4580),
    # Line 2: 11000..13800 "Sa umaga, tayo ay aawit."
    ("Sa", 11000, 11360),
    ("umaga", 11400, 12280),
    ("tayo", 12400, 12770),
    ("ay", 12800, 12980),
    ("aawit", 13000, 13760),
    # Line 3: 21500..24900 "Sa pag-ibig, ako'y laging masaya."
    ("Sa", 21500, 21860),
    ("pag-ibig", 21900, 22740),
    ("ako'y", 22800, 23450),
    ("laging", 23500, 24150),
    ("masaya", 24200, 24860),
    # Line 4: 32500..35800 "Sabay-sabay nating ituloy ang kanta."
    ("Sabay-sabay", 32500, 33350),
    ("nating", 33400, 34050),
    ("ituloy", 34100, 34750),
    ("ang", 34800, 35160),
    ("kanta", 35200, 35780),
]

EVENING_RAIN_DURATION_MS = 35000
EVENING_RAIN_LINES = [
    ("Softly the rain taps on the window pane", 6000, 9500),
    ("We hum the melody again and again", 15500, 19000),
    ("Waiting for the chorus in the quiet room", 25000, 28800),
]


def read_wav_mono_float(path: Path) -> tuple[int, list[float]]:
    with wave.open(str(path), "rb") as wf:
        sr = wf.getframerate()
        nch = wf.getnchannels()
        sw = wf.getsampwidth()
        nframes = wf.getnframes()
        raw = wf.readframes(nframes)
    if sw != 2:
        raise ValueError(f"Expected 16-bit WAV, got {sw * 8}-bit")
    total_samples = len(raw) // 2
    ints = struct.unpack(f"<{total_samples}h", raw)
    if nch == 1:
        return sr, [s / 32768.0 for s in ints]
    mono = []
    for i in range(0, len(ints), nch):
        mono.append(sum(ints[i : i + nch]) / (nch * 32768.0))
    return sr, mono


def resample_linear(samples: list[float], src_sr: int, dst_sr: int) -> list[float]:
    if src_sr == dst_sr or not samples:
        return samples
    ratio = src_sr / dst_sr
    out_len = max(1, int(round(len(samples) / ratio)))
    out = [0.0] * out_len
    n = len(samples)
    for i in range(out_len):
        pos = i * ratio
        idx = int(pos)
        frac = pos - idx
        if idx + 1 < n:
            out[i] = samples[idx] * (1.0 - frac) + samples[idx + 1] * frac
        else:
            out[i] = samples[min(idx, n - 1)]
    return out


def trim_silence(samples: list[float], threshold: float = 0.015) -> list[float]:
    start = 0
    while start < len(samples) and abs(samples[start]) < threshold:
        start += 1
    end = len(samples) - 1
    while end > start and abs(samples[end]) < threshold:
        end -= 1
    if start >= end:
        return samples
    return samples[start : end + 1]


def fit_to_duration(samples: list[float], max_samples: int) -> list[float]:
    if not samples or max_samples <= 0:
        return []
    if len(samples) <= max_samples:
        out = list(samples)
    else:
        # Time-compress slightly so the full word finishes cleanly before next boundary
        ratio = len(samples) / max_samples
        out = [0.0] * max_samples
        n = len(samples)
        for i in range(max_samples):
            pos = i * ratio
            idx = int(pos)
            frac = pos - idx
            if idx + 1 < n:
                out[i] = samples[idx] * (1.0 - frac) + samples[idx + 1] * frac
            else:
                out[i] = samples[min(idx, n - 1)]
    # Smooth 4ms fade-in/out to prevent clicks at boundaries
    fade = min(int(0.004 * SAMPLE_RATE), len(out) // 4)
    for i in range(fade):
        g = i / max(1, fade)
        out[i] *= g
        out[-(i + 1)] *= g
    return out


def synthesize_sapi_batch(items: list[tuple[str, int, int]]) -> dict[int, list[float]] | None:
    """Synthesizes each text item into a WAV file via Windows SAPI in one PowerShell call."""
    if os.name != "nt":
        return None
    with tempfile.TemporaryDirectory() as tmpdir:
        tmp = Path(tmpdir)
        ps_lines = [
            "Add-Type -AssemblyName System.Speech",
            "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer",
            "$s.Rate = 1",
            "$s.Volume = 100",
        ]
        for idx, (text, _, _) in enumerate(items):
            out_wav = tmp / f"clip_{idx}.wav"
            safe_text = text.replace("'", "''")
            ps_lines.append(f"$s.SetOutputToWaveFile('{out_wav}')")
            ps_lines.append(f"$s.Speak('{safe_text}')")
        ps_lines.append("$s.Dispose()")

        script_path = tmp / "tts.ps1"
        script_path.write_text("\n".join(ps_lines), encoding="utf-8")

        res = subprocess.run(
            ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(script_path)],
            capture_output=True,
            text=True,
        )
        if res.returncode != 0:
            return None

        clips: dict[int, list[float]] = {}
        for idx in range(len(items)):
            out_wav = tmp / f"clip_{idx}.wav"
            if not out_wav.exists():
                return None
            sr, samples = read_wav_mono_float(out_wav)
            samples = resample_linear(samples, sr, SAMPLE_RATE)
            samples = trim_silence(samples)
            clips[idx] = samples
        return clips


def synthesize_formant_fallback(text: str, duration_ms: int) -> list[float]:
    """Deterministic vocal-like formant fallback when SAPI is unavailable."""
    n = max(1, int(SAMPLE_RATE * duration_ms / 1000))
    vowels = [c for c in text.lower() if c in "aeiou"] or ["a"]
    formants = {
        "a": (730, 1090, 2440),
        "e": (530, 1840, 2480),
        "i": (270, 2290, 3010),
        "o": (570, 840, 2410),
        "u": (300, 870, 2240),
    }
    out = [0.0] * n
    f0_base = 220.0
    for i in range(n):
        t = i / SAMPLE_RATE
        v_idx = min(len(vowels) - 1, int((i / n) * len(vowels)))
        f1, f2, f3 = formants[vowels[v_idx]]
        f0 = f0_base * (1.0 + 0.015 * math.sin(2 * math.pi * 5.2 * t))
        env = math.sin(math.pi * (i / n)) ** 0.4
        sig = (
            0.55 * math.sin(2 * math.pi * f0 * t)
            + 0.30 * math.sin(2 * math.pi * f1 * t)
            + 0.12 * math.sin(2 * math.pi * f2 * t)
            + 0.05 * math.sin(2 * math.pi * f3 * t)
        )
        out[i] = 0.55 * env * sig
    return out


def generate_backing_track(duration_ms: int) -> list[float]:
    """Original warm electric-piano chord progression (C - Am - F - G) at 100 BPM."""
    total_samples = int(SAMPLE_RATE * duration_ms / 1000)
    buf = [0.0] * total_samples
    chords = [
        [261.63, 329.63, 392.00],  # C major
        [220.00, 261.63, 329.63],  # A minor
        [174.61, 220.00, 261.63],  # F major
        [196.00, 246.94, 293.66],  # G major
    ]
    bar_sec = 2.4
    fade_out_sec = 1.5
    dur_sec = duration_ms / 1000.0

    for i in range(total_samples):
        t = i / SAMPLE_RATE
        bar_idx = int(t / bar_sec)
        bar_t = t - bar_idx * bar_sec
        chord = chords[bar_idx % len(chords)]

        # Soft electric-piano decay envelope per bar
        attack = min(1.0, bar_t / 0.04)
        decay = math.exp(-bar_t * 0.9)
        chord_env = attack * (0.35 + 0.65 * decay)

        sample = 0.0
        for freq in chord:
            sample += 0.55 * math.sin(2 * math.pi * freq * t)
            sample += 0.15 * math.sin(2 * math.pi * (freq * 2) * t) * math.exp(-bar_t * 2.2)

        # Gentle bass root note
        bass_freq = chord[0] * 0.5
        sample += 0.45 * math.sin(2 * math.pi * bass_freq * t) * chord_env

        # Soft metronomic pulse every 0.6s
        beat_t = t % 0.6
        if beat_t < 0.025:
            pulse = math.sin(2 * math.pi * 160 * beat_t) * math.exp(-beat_t * 140)
            sample += 0.25 * pulse

        # Master fade in/out
        master = 1.0
        if t < 0.3:
            master = t / 0.3
        elif t > dur_sec - fade_out_sec:
            master = max(0.0, (dur_sec - t) / fade_out_sec)

        buf[i] = 0.095 * sample * chord_env * master
    return buf


def build_track(
    duration_ms: int,
    items: list[tuple[str, int, int]],
    output_path: Path,
) -> str:
    backing = generate_backing_track(duration_ms)
    sapi_clips = synthesize_sapi_batch(items)
    engine = "Windows SAPI TTS" if sapi_clips is not None else "formant fallback"

    for idx, (text, start_ms, end_ms) in enumerate(items):
        slot_ms = max(60, end_ms - start_ms)
        max_samples = int(SAMPLE_RATE * slot_ms / 1000)
        if sapi_clips is not None:
            clip = fit_to_duration(sapi_clips[idx], max_samples)
        else:
            clip = fit_to_duration(synthesize_formant_fallback(text, slot_ms), max_samples)

        # Normalize clip peak to ~0.78 so vocals sit clearly above backing
        peak = max((abs(s) for s in clip), default=0.0)
        gain = 0.78 / peak if peak > 1e-4 else 1.0

        start_sample = int(SAMPLE_RATE * start_ms / 1000)
        for j, s in enumerate(clip):
            pos = start_sample + j
            if pos < len(backing):
                backing[pos] += s * gain

    # Soft limiter & 16-bit PCM write
    output_path.parent.mkdir(parents=True, exist_ok=True)
    pcm = bytearray(len(backing) * 2)
    for i, s in enumerate(backing):
        clamped = max(-0.98, min(0.98, s))
        struct.pack_into("<h", pcm, i * 2, int(clamped * 32767))

    with wave.open(str(output_path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(SAMPLE_RATE)
        wf.writeframes(pcm)

    return engine


def main() -> None:
    repo_root = Path(__file__).resolve().parent.parent
    demo_out = repo_root / "public" / "demo" / "sa-umaga-demo.wav"
    sample_out = repo_root / "samples" / "evening-rain-sample.wav"

    engine1 = build_track(DEMO_DURATION_MS, DEMO_WORDS, demo_out)
    engine2 = build_track(EVENING_RAIN_DURATION_MS, EVENING_RAIN_LINES, sample_out)
    print(f"Generated {demo_out} ({engine1})")
    print(f"Generated {sample_out} ({engine2})")


if __name__ == "__main__":
    main()
