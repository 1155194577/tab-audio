import unittest

import numpy as np

from speech_token_infill import FADE, splice, swap_acoustics


class SpeechTokenInfillTests(unittest.TestCase):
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
