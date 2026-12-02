import json
from pathlib import Path
import runpy
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))

from lyric_alignment import (
    AlignmentError, atomic_write, build_document, ffmpeg_executable,
    seconds_to_ms, serialize_lrc, stable_ts_engine,
)

CASES = json.loads((ROOT / "tests/fixtures/alignment-cases.json").read_text(encoding="utf-8"))
CLI = runpy.run_path(str(ROOT / "scripts/sync-lyrics.py"))


class AlignmentContractTests(unittest.TestCase):
    def test_rounding(self):
        for case in CASES["roundingCases"]:
            self.assertEqual(seconds_to_ms(case["seconds"]), case["expectedMs"])

    def test_conversions(self):
        for case in CASES["conversionCases"]:
            with self.subTest(case=case["name"]):
                expected = case["expected"]
                if not expected["ok"]:
                    with self.assertRaises(AlignmentError) as failure:
                        build_document(case["lines"], case["durationMs"])
                    self.assertEqual(failure.exception.code, expected["errorCode"])
                    continue
                document, warnings = build_document(case["lines"], case["durationMs"])
                self.assertEqual(document, expected["document"])
                self.assertEqual(len(warnings), expected["warningsCount"])
                if "expectedLrc" in expected:
                    self.assertEqual(serialize_lrc(document["lines"]), expected["expectedLrc"])
                if "expectedWordSlices" in expected:
                    line = document["lines"][0]
                    text = line["text"].encode("utf-16-le")
                    slices = [text[w["from"] * 2:w["to"] * 2].decode("utf-16-le") for w in line["words"]]
                    self.assertEqual(slices, expected["expectedWordSlices"])

    def test_lrc_rejects_invalid_and_duplicate_starts(self):
        line = {"startMs": 2, "endMs": 3, "text": "Word"}
        for lines in ([line, line], [dict(line, startMs=-1)]):
            with self.assertRaises(AlignmentError):
                serialize_lrc(lines)


def run_golden_cli(destination, file_format):
    case = CASES["conversionCases"][0]
    args = CLI["parser"]().parse_args([
        str(ROOT / "samples/evening-rain-sample.wav"), "--output", str(destination),
        "--format", file_format,
    ])
    CLI["run"](args, engine=lambda *_: case["lines"], decoder=lambda _: ([], case["durationMs"]))


class CliTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.directory = Path(directory.name)
        self.audio = self.directory / "vocal take.wav"
        self.audio.write_bytes(b"decoder stub")
        self.lyrics = self.directory / "sung lyrics.txt"
        self.lyrics.write_bytes("\ufeff  Sing it loud! \r\n\r\n[Interlude]\r\n  Sing it loud! \r\n".encode("utf-8"))
        self.output = self.directory / "session.json"

    def run_cli(self, *options, engine=lambda *_: [], output=None):
        args = CLI["parser"]().parse_args([
            str(self.audio), "--output", str(output or self.output), *options,
        ])
        CLI["run"](args, engine=engine, decoder=lambda _: ([], 20000))

    def test_forced_sheet_preserves_exact_text_and_repeated_occurrences(self):
        def engine(_pcm, rows, language, model):
            self.assertEqual(language, "tl")
            self.assertEqual(model, "base")
            self.assertEqual(rows, [(1, "  Sing it loud! "), (4, "  Sing it loud! ")])
            return [
                {"text": text, "sourceLineNumber": row, "segmentStartSec": start,
                 "segmentEndSec": start + 2, "observations": [
                     {"text": word, "startSec": start + offset / 2}
                     for offset, word in enumerate(("Sing", "it", "loud"))
                 ]}
                for (row, text), start in zip(rows, (6, 14))
            ]

        self.run_cli("--lyrics", str(self.lyrics), "--language", "tl", engine=engine)
        lines = json.loads(self.output.read_text(encoding="utf-8"))["lines"]
        self.assertEqual([line["startMs"] for line in lines], [6000, 14000])
        self.assertEqual([line["text"] for line in lines], ["  Sing it loud! "] * 2)
        self.assertEqual(lines[0]["words"][0], {"from": 2, "to": 6, "startMs": 6000})

    def test_rejects_invalid_inputs_and_outputs_before_inference(self):
        def never(*_):
            self.fail("preflight reached inference")

        with self.assertRaisesRegex(AlignmentError, "requires --language"):
            self.run_cli("--lyrics", str(self.lyrics), engine=never)
        with self.assertRaisesRegex(AlignmentError, "aliases an input"):
            self.run_cli("--force", engine=never, output=self.audio)
        self.output.write_text("existing", encoding="utf-8")
        with self.assertRaisesRegex(AlignmentError, "already exists"):
            self.run_cli(engine=never)
        self.lyrics.write_text("\n[Interlude]\n", encoding="utf-8")
        with self.assertRaisesRegex(AlignmentError, "no sung lines"):
            self.run_cli("--force", "--lyrics", str(self.lyrics), "--language", "en", engine=never)
        self.assertEqual(self.output.read_text(), "existing")

    def test_rejects_missing_occurrence_and_malformed_engine_data(self):
        with self.assertRaisesRegex(AlignmentError, "Source row 4"):
            self.run_cli("--lyrics", str(self.lyrics), "--language", "en",
                         engine=lambda *_: [{"text": "  Sing it loud! "}])
        with self.assertRaisesRegex(AlignmentError, "malformed"):
            self.run_cli(engine=lambda *_: [{"text": "word"}])
        self.assertFalse(self.output.exists())

    def test_atomic_failure_and_competing_writer_preserve_output(self):
        self.output.write_text("existing")
        with patch("lyric_alignment.os.fsync", side_effect=OSError("write failed")):
            with self.assertRaisesRegex(OSError, "write failed"):
                atomic_write(self.output, "replacement", True)
        with self.assertRaises(FileExistsError):
            atomic_write(self.output, "replacement", False)
        self.assertEqual(self.output.read_text(), "existing")
        self.assertFalse(list(self.directory.glob(".sync-lyrics-*")))

    def test_missing_dependencies_are_actionable(self):
        with patch("lyric_alignment.shutil.which", return_value=None), patch.dict(sys.modules, {"imageio_ffmpeg": None}):
            with self.assertRaisesRegex(AlignmentError, "FFmpeg is required"):
                ffmpeg_executable()
        with patch.dict(sys.modules, {"stable_whisper": None}):
            with self.assertRaisesRegex(AlignmentError, "requirements-alignment"):
                stable_ts_engine([], None, None, "base")
