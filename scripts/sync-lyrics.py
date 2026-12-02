"""Generate app-compatible timed lyrics for a local recording."""

import argparse
import json
from pathlib import Path
import sys
import tempfile

from lyric_alignment import (
    AlignmentError, MAX_AUDIO_BYTES, atomic_write, build_document, decode_audio,
    read_lyric_sheet, serialize_lrc, stable_ts_engine,
)


def parser():
    arguments = argparse.ArgumentParser(description=__doc__)
    arguments.add_argument("audio", type=Path, help="local MP3 or WAV recording")
    arguments.add_argument("--lyrics", type=Path, help="UTF-8 lyric sheet in performance order")
    arguments.add_argument("--language", help="Whisper language code, such as en or tl")
    arguments.add_argument("--model", default="base", help="Whisper model name (default: base)")
    arguments.add_argument("--format", choices=("json", "lrc"), default="json")
    arguments.add_argument("--output", type=Path, help="destination (default: sibling of audio file)")
    arguments.add_argument("--force", action="store_true", help="replace an existing output")
    return arguments


def readable_file(path, description):
    if not path.is_file():
        raise AlignmentError(f"{description} must be a readable file: {path}")
    with path.open("rb") as source:
        if not source.read(1):
            raise AlignmentError(f"{description} is empty: {path}")


def check_destination(destination, inputs, force):
    for source in inputs:
        if source is None:
            continue
        if destination.resolve() == source.resolve() or (
            destination.exists() and destination.samefile(source)
        ):
            raise AlignmentError(f"Output aliases an input file: {source}")
    if destination.is_symlink() or (destination.exists() and not destination.is_file()):
        raise AlignmentError(f"Output must be a regular file path: {destination}")
    if destination.exists() and not force:
        raise AlignmentError(f"Output already exists: {destination}. Use --force to replace it.")
    # Probe actual write access before inference, including parent directory ACLs.
    with tempfile.TemporaryFile(dir=destination.parent):
        pass


def run(args, *, engine=stable_ts_engine, decoder=decode_audio):
    if args.audio.suffix.lower() not in (".mp3", ".wav"):
        raise AlignmentError("Choose an MP3 or WAV recording")
    readable_file(args.audio, "Recording")
    if args.audio.stat().st_size > MAX_AUDIO_BYTES:
        raise AlignmentError("The recording exceeds the 40 MiB limit")
    if args.lyrics is not None and not (args.language or "").strip():
        raise AlignmentError("Forced alignment requires --language (for example, --language tl)")
    destination = args.output or args.audio.with_suffix(f".{args.format}")
    check_destination(destination, (args.audio, args.lyrics), args.force)
    rows, warnings = read_lyric_sheet(args.lyrics) if args.lyrics is not None else (None, [])
    pcm, duration_ms = decoder(args.audio)
    try:
        inputs = engine(pcm, rows, args.language, args.model)
        if rows:
            for index, (row, text) in enumerate(rows):
                if index >= len(inputs) or inputs[index]["text"] != text:
                    raise AlignmentError(f"Source row {row} ({text!r}): No corresponding aligned occurrence")
            if len(inputs) != len(rows):
                raise AlignmentError("The aligner returned extra lyric occurrences")
        document, timing_warnings = build_document(inputs, duration_ms)
    except (AttributeError, IndexError, KeyError, TypeError) as error:
        raise AlignmentError(f"The model returned malformed lyric data: {error}") from error
    lines = document["lines"]
    content = (json.dumps(document, ensure_ascii=False, indent=2)
               if args.format == "json" else serialize_lrc(lines))
    check_destination(destination, (args.audio, args.lyrics), args.force)
    atomic_write(destination, content + "\n", args.force)
    for warning in warnings + timing_warnings:
        print(f"Warning: {warning}", file=sys.stderr)
    word_count = sum("words" in line for line in lines)
    print(f"Wrote {destination} ({duration_ms} ms, {word_count} word-timed and {len(lines) - word_count} line-only cues)", file=sys.stderr)


def main():
    args = parser().parse_args()
    try:
        run(args)
        return 0
    except FileExistsError as error:
        print(f"Output already exists: {error.filename2 or error.filename}. Use --force to replace it.", file=sys.stderr)
    except (AlignmentError, OSError, RuntimeError, UnicodeError, ValueError) as error:
        print(f"Alignment failed: {error}", file=sys.stderr)
    except KeyboardInterrupt:
        print("Alignment cancelled.", file=sys.stderr)
        return 130
    return 1


if __name__ == "__main__":
    sys.exit(main())
