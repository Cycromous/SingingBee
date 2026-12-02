"""Shared lyric format rules and the optional stable-ts adapter."""

import array
import math
from numbers import Real
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unicodedata


class AlignmentError(ValueError):
    def __init__(self, message, code="alignment-error"):
        super().__init__(message)
        self.code = code


def seconds_to_ms(seconds):
    if isinstance(seconds, bool) or not isinstance(seconds, Real) or not math.isfinite(seconds) or seconds < 0:
        return None
    milliseconds = seconds * 1000 + 0.5
    return math.floor(milliseconds) if math.isfinite(milliseconds) else None


def lexical(character):
    return unicodedata.category(character)[0] in "LN"


def word_spans(text):
    index = 0
    while index < len(text):
        if not lexical(text[index]):
            index += 1
            continue
        start = index
        index += 1
        while index < len(text):
            if lexical(text[index]):
                index += 1
            elif text[index] in "'’-" and index + 1 < len(text) and lexical(text[index + 1]):
                index += 2
            else:
                break
        yield start, index, text[start:index]


def matching_text(text):
    normalized = unicodedata.normalize("NFKD", text).lower()
    return "".join(character for character in normalized if lexical(character))


def utf16_length(text):
    return len(text.encode("utf-16-le")) // 2


def match_words(text, observations, start, end):
    tokens = [(matching_text(obs["text"]), obs) for obs in observations]
    tokens = [(bare, obs) for bare, obs in tokens if bare]
    words = []
    cursor = 0
    previous = start - 1
    for left, right, word in word_spans(text):
        if cursor == len(tokens):
            raise AlignmentError(f"Missing word observation for {word!r}")
        target = matching_text(word)
        onset = seconds_to_ms(tokens[cursor][1].get("startSec"))
        combined = ""
        while cursor < len(tokens) and len(combined) < len(target) and target.startswith(combined):
            bare, token = tokens[cursor]
            if len(list(word_spans(token["text"]))) > 1:
                raise AlignmentError(f"Observation {token['text'].strip()!r} spans multiple words")
            combined += bare
            cursor += 1
        if combined != target:
            raise AlignmentError(f"Ambiguous or mismatched observation for {word!r}")
        if onset is None or not start <= onset < end or onset <= previous:
            raise AlignmentError(f"Missing, duplicate, or out-of-range onset for {word!r}")
        words.append({"from": utf16_length(text[:left]), "to": utf16_length(text[:right]), "startMs": onset})
        previous = onset
    if cursor < len(tokens):
        raise AlignmentError("Unmatched extra word observations")
    return words


def build_document(line_inputs, duration_ms):
    if type(duration_ms) is not int or duration_ms <= 0:
        raise AlignmentError("Decoded audio duration must be a positive integer", "invalid-duration")
    provisional = []
    for index, line in enumerate(line_inputs, 1):
        text = line["text"]
        if not text.strip():
            continue
        row = line.get("sourceLineNumber", index)
        observations = line["observations"]
        lexical_observations = [obs for obs in observations if matching_text(obs["text"])] or observations
        start = seconds_to_ms(line.get("segmentStartSec"))
        end = seconds_to_ms(line.get("segmentEndSec"))
        if start is None and lexical_observations:
            start = seconds_to_ms(lexical_observations[0].get("startSec"))
        if end is None and lexical_observations:
            end = seconds_to_ms(lexical_observations[-1].get("endSec"))
        label = f"Line {row} ({text!r})"
        if start is None or end is None:
            raise AlignmentError(f"{label}: Missing measured {'start' if start is None else 'end'} timestamp", "invalid-line-timing")
        if start >= duration_ms or (provisional and start <= provisional[-1][0]):
            raise AlignmentError(f"{label}: Start timestamp is outside the recording or does not advance", "invalid-line-timing")
        provisional.append((start, end, text, observations, row))

    if not provisional:
        raise AlignmentError(
            "No lyrics were recognized. Try a clearer vocal recording or import timed lyrics manually.",
            "empty-result",
        )

    lines = []
    warnings = []
    for index, (start, end, text, observations, row) in enumerate(provisional):
        next_start = provisional[index + 1][0] if index + 1 < len(provisional) else duration_ms
        end = min(end, next_start)
        if end <= start:
            raise AlignmentError(f"Line {row} ({text!r}): Empty or inverted interval [{start}, {end})", "invalid-line-timing")
        line = {"startMs": start, "endMs": end, "text": text}
        try:
            words = match_words(text, observations, start, end)
            if words:
                line["words"] = words
        except AlignmentError as error:
            warnings.append(f"Line {row}: {error}. Using line-only timing.")
        lines.append(line)
    return {"version": 1, "lines": lines}, warnings


def serialize_lrc(lines):
    if not lines:
        raise AlignmentError("Cannot export empty lyrics")
    output = []
    previous = -1
    for index, line in enumerate(lines, 1):
        start = line["startMs"]
        if type(start) is not int or start <= previous:
            raise AlignmentError(f"Line {index}: Invalid or duplicate LRC start")
        text = re.sub(r"[\r\n]+", " ", line["text"]).strip()
        if not text:
            raise AlignmentError(f"Line {index}: Empty LRC text")
        minutes, remainder = divmod(start, 60000)
        seconds, milliseconds = divmod(remainder, 1000)
        separator = " " if text.startswith("[") else ""
        output.append(f"[{minutes:02}:{seconds:02}.{milliseconds:03}]{separator}{text}")
        previous = start
    return "\n".join(output)


SAMPLE_RATE = 16000
MAX_DURATION_MS = 480000
MAX_AUDIO_BYTES = 40 * 1024 * 1024
INSTRUMENTAL = re.compile(
    r"^[\[(]?\s*(instrumental|music|interlude|intro|outro|solo|break|ad[\s-]?lib|vocalizing)\s*[\])]?$",
    re.IGNORECASE,
)


def is_sung(text):
    return bool(next(word_spans(text), None)) and not INSTRUMENTAL.fullmatch(text.strip())


def read_lyric_sheet(path):
    rows = []
    warnings = []
    with path.open(encoding="utf-8-sig") as source:
        for row, raw in enumerate(source, 1):
            text = raw.rstrip("\r\n")
            if not text.strip():
                continue
            if not is_sung(text):
                warnings.append(f"Source row {row}: Skipped instrumental marker {text!r}.")
                continue
            rows.append((row, text))
    if not rows:
        raise AlignmentError("The lyric sheet has no sung lines")
    return rows, warnings


def ffmpeg_executable():
    executable = shutil.which("ffmpeg")
    if executable:
        return executable
    try:
        import imageio_ffmpeg
        return imageio_ffmpeg.get_ffmpeg_exe()
    except (ImportError, RuntimeError) as error:
        raise AlignmentError("FFmpeg is required. Add it to PATH or install the alignment requirements.") from error


def decode_audio(path):
    command = [
        ffmpeg_executable(), "-nostdin", "-v", "error", "-xerror", "-i", str(path),
        "-map", "0:a:0", "-t", "481", "-ac", "1", "-ar", str(SAMPLE_RATE),
        "-f", "f32le", "-c:a", "pcm_f32le", "-",
    ]
    result = subprocess.run(command, capture_output=True, check=False)
    if result.returncode:
        detail = result.stderr.decode("utf-8", errors="replace").strip()
        raise AlignmentError(f"FFmpeg could not decode the recording: {detail}")
    pcm = array.array("f")
    pcm.frombytes(result.stdout)
    if sys.byteorder == "big":
        pcm.byteswap()
    duration = seconds_to_ms(len(pcm) / SAMPLE_RATE)
    if not duration or duration > MAX_DURATION_MS:
        raise AlignmentError("Decoded recording must be nonempty and at most 8 minutes long")
    if not any(pcm):
        raise AlignmentError("The decoded recording is silent. Choose audio with audible vocals.")
    return pcm, duration


def stable_ts_engine(pcm, rows, language, model_name):
    try:
        import numpy as np
        import stable_whisper
        from whisper.tokenizer import LANGUAGES, TO_LANGUAGE_CODE
    except (ImportError, OSError) as error:
        raise AlignmentError("Install scripts/requirements-alignment.txt in an isolated Python environment.") from error

    if language:
        language = TO_LANGUAGE_CODE.get(language.lower(), language.lower())
        if language not in LANGUAGES:
            raise AlignmentError(f"Unknown Whisper language {language!r}. Use a language code such as en or tl.")
    if model_name.endswith(".en") and (rows and language != "en" or language and language != "en"):
        raise AlignmentError("An English-only model requires English input. Use a multilingual model.")
    wave = np.asarray(pcm, dtype=np.float32)
    model = stable_whisper.load_model(model_name, device="cpu")
    if rows:
        text = "\n".join(text.strip() for _, text in rows)
        result = model.align(wave, text, language=language, original_split=True, verbose=None)
    else:
        result = model.transcribe(wave, language=language, task="transcribe", word_timestamps=True, fp16=False, verbose=None)
    if result is None:
        if rows:
            row, text = rows[0]
            raise AlignmentError(f"Source row {row} ({text!r}): The aligner returned no measured occurrences.")
        raise AlignmentError("No lyrics were recognized. Try a clearer vocal recording.")

    segments = result.to_dict()["segments"]
    if not isinstance(segments, list):
        raise AlignmentError("The engine did not return a segment list")
    if not rows:
        return [line_from_segment(segment) for segment in segments if is_sung(segment["text"])]

    lines = []
    for index, (row, text) in enumerate(rows):
        segment = segments[index] if index < len(segments) else None
        if segment is None or matching_text(segment["text"]) != matching_text(text):
            raise AlignmentError(f"Source row {row} ({text!r}): No corresponding aligned occurrence")
        lines.append(dict(line_from_segment(segment), text=text, sourceLineNumber=row))
    if len(segments) != len(rows):
        raise AlignmentError("The aligner returned extra lyric occurrences")
    return lines


def line_from_segment(segment):
    return {
        "text": segment["text"].strip(),
        "segmentStartSec": segment.get("start"),
        "segmentEndSec": segment.get("end"),
        "observations": [
            {"text": word["word"], "startSec": word.get("start"), "endSec": word.get("end"),
             "segmentId": segment.get("id")}
            for word in segment.get("words") or []
        ],
    }


def atomic_write(destination, content, force):
    descriptor, temporary = tempfile.mkstemp(dir=destination.parent, prefix=".sync-lyrics-")
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8", newline="\n") as output:
            output.write(content)
            output.flush()
            os.fsync(output.fileno())
        if force:
            os.replace(temporary, destination)
        else:
            # Linking publishes the complete file and fails atomically if another writer won.
            os.link(temporary, destination)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)
