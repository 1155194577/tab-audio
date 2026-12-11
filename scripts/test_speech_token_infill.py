from pathlib import Path
import struct
import tempfile
import unittest

import numpy as np

from speech_token_infill import FADE, RATE, read_wav, splice, swap_acoustics


class SpeechTokenInfillTests(unittest.TestCase):
    def test_reads_extensible_mono_pcm(self):
        pcm_subformat = bytes.fromhex("0100000000001000800000aa00389b71")
        fmt = struct.pack("<HHIIHHHHI", 0xFFFE, 1, RATE, RATE * 2, 2, 16, 22, 16, 4)
        fmt += pcm_subformat
        pcm = struct.pack("<hh", -32768, 16384)
        chunks = b"WAVEfmt " + struct.pack("<I", len(fmt)) + fmt + b"data" + struct.pack("<I", len(pcm)) + pcm
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "extensible.wav"
            path.write_bytes(b"RIFF" + struct.pack("<I", len(chunks)) + chunks)
            np.testing.assert_array_equal(read_wav(path), [-1.0, 0.5])

    def test_retains_semantics_and_tiles_all_seven_residual_layers(self):
        tts = [list(range(start, start + 8)) for start in (10, 20, 30)]
        voice = [list(range(start, start + 8)) for start in (100, 200)]
        swapped = swap_acoustics(tts, voice)
        self.assertEqual(swapped, [
            [10, *range(101, 108)],
            [20, *range(201, 208)],
            [30, *range(101, 108)],
        ])
        self.assertEqual(tts[0], list(range(10, 18)))

    def test_splice_keeps_outside_unchanged_and_blends_both_edges(self):
        start, end = FADE, FADE * 4
        source = np.full(FADE * 5, 0.75)
        inserted = np.full(end - start, 0.25)
        output = splice(source, start, end, inserted)
        self.assertEqual(len(output), len(source))
        np.testing.assert_array_equal(output[:start], source[:start])
        np.testing.assert_array_equal(output[end:], source[end:])
        self.assertAlmostEqual(output[start + FADE // 2], 0.5)
        self.assertAlmostEqual(output[end - 1 - FADE // 2], 0.5)
        np.testing.assert_array_equal(output[start + FADE:end - FADE], 0.25)

    def test_splice_centers_short_word_and_rejects_overlong_word(self):
        output = splice(np.ones(FADE * 4), 0, FADE * 4, np.full(2, 0.5))
        np.testing.assert_array_equal(output[FADE * 2 - 2:FADE * 2 + 2], [0, 0.5, 0.5, 0])
        with self.assertRaisesRegex(ValueError, "does not fit"):
            splice(np.ones(5), 1, 4, np.zeros(4))


if __name__ == "__main__":
    unittest.main()
