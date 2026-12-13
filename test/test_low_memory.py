import os
import pathlib
import sys
import unittest
from unittest.mock import patch

import numpy as np

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / 'ocr'))
import low_memory


class FakeDetector:
    """Finds each known line that lies fully inside the band it is given."""
    limit_type = 'min'

    def __init__(self, lines):
        self.lines, self.limit_side_len, self.calls = lines, 1200, []

    def __call__(self, image):
        self.calls.append((image.shape, self.limit_side_len))
        top = int(image[0, 0, 0]) * 256 + int(image[0, 0, 1])
        found = []
        for x0, y0, x1, y1 in self.lines:
            a, b = max(y0, top), min(y1, top + image.shape[0])
            if b - a >= 4:  # A cut line is still reported, clipped at the band edge.
                found.append(np.array([[x0, a - top], [x1, a - top], [x1, b - top], [x0, b - top]], dtype=np.float32))
        return (np.array(found), 0) if found else (None, 0)


def page(height=3300, width=2750):
    image = np.zeros((height, width, 3), dtype=np.uint8)
    rows = np.arange(height)
    image[:, :, 0] = (rows // 256)[:, None]
    image[:, :, 1] = (rows % 256)[:, None]
    return image


class LowMemoryTests(unittest.TestCase):
    def test_disabled_by_default(self):
        with patch.dict(os.environ, {}, clear=True):
            self.assertFalse(low_memory.enabled())
            self.assertEqual(low_memory.crop_detector_settings(), {})

    def test_crop_detector_is_bounded_when_enabled(self):
        with patch.dict(os.environ, {'OCR_LOW_MEMORY': '1'}, clear=True):
            self.assertEqual(low_memory.crop_detector_settings(), {'det_limit_type': 'min', 'det_limit_side_len': 384})
        with patch.dict(os.environ, {'OCR_LOW_MEMORY': '1', 'OCR_CROP_DET_SIDE': '0'}, clear=True):
            self.assertEqual(low_memory.crop_detector_settings(), {'det_limit_type': 'max'})

    def test_bands_cover_the_page_with_bounded_area(self):
        for height, width in ((3300, 2750), (2550, 3300), (3168, 2448), (300, 2000)):
            rows = low_memory.bands(height, width)
            self.assertEqual(rows[0][0], 0)
            self.assertEqual(rows[-1][1], height)
            for (top, bottom), (next_top, _) in zip(rows, rows[1:]):
                self.assertGreaterEqual(bottom - next_top, low_memory.OVERLAP)
            self.assertLessEqual(max(bottom - top for top, bottom in rows) * width, 1_400_000)

    def test_every_line_is_found_once_and_whole(self):
        image = page()
        cuts = {edge for band in low_memory.bands(*image.shape[:2]) for edge in band}
        lines = [(100, y, 900, y + 40) for y in range(10, 3250, 55)]
        lines += [(1000, cut - 20, 1800, cut + 20) for cut in sorted(cuts) if 0 < cut < 3300]  # Lines on a cut.
        detector = FakeDetector(lines)
        boxes = low_memory.detect_boxes(detector, image)
        found = sorted((float(b[:, 0].min()), float(b[:, 1].min()), float(b[:, 0].max()), float(b[:, 1].max())) for b in boxes)
        self.assertEqual(found, sorted(tuple(map(float, line)) for line in lines))
        self.assertEqual(detector.limit_side_len, 1200)  # Restored after the page.
        self.assertTrue(all(limit <= shape[0] for shape, limit in detector.calls))  # Bands are never enlarged.


if __name__ == '__main__':
    unittest.main()
