import sys
import pathlib
import unittest
import cv2
import numpy as np
from PIL import Image, ImageDraw

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / 'ocr'))
from deskew import straighten, clearly_straight

cv2.setNumThreads(1)


def previous_straighten(image):
    gray = np.array(image.convert('L'))
    lines = cv2.HoughLinesP(cv2.Canny(gray, 80, 180), 1, np.pi / 1800,
                            threshold=100, minLineLength=gray.shape[1] * .35, maxLineGap=20)
    angles = []
    for x0, y0, x1, y1 in (lines.reshape(-1, 4) if lines is not None else []):
        if x1 == x0:
            continue
        angle = float(np.degrees(np.arctan((int(y1)-int(y0))/(int(x1)-int(x0)))))
        if abs(angle) < 3:
            angles.append(angle)
    angle = float(np.median(angles)) if len(angles) >= 4 else 0
    if .35 < abs(angle) < 3:
        return image.rotate(angle, resample=Image.Resampling.BICUBIC, expand=False, fillcolor='white'), angle
    return image, 0


class DeskewRegressionTests(unittest.TestCase):
    def test_rotation_thresholds_and_tilted_forms_match_original_pixels(self):
        base = Image.new('RGB', (1400, 1800), 'white')
        draw = ImageDraw.Draw(base)
        for y in range(150, 1700, 70):
            draw.line((80, y, 1320, y), fill='black', width=2)
        for x in [80, 650, 1320]:
            draw.line((x, 150, x, 1690), fill='black', width=2)
        for angle in [0, .1, -.1, .3, -.3, .35, -.35, .4, -.4, 1.5, -1.5, 2.9]:
            with self.subTest(angle=angle):
                sample = base.rotate(angle, resample=Image.Resampling.BICUBIC, fillcolor='white')
                previous, old_angle = previous_straighten(sample)
                actual, new_angle, method = straighten(sample)
                self.assertEqual(old_angle, new_angle)
                self.assertTrue(np.array_equal(np.asarray(previous), np.asarray(actual)))
                if abs(angle) >= .3:
                    self.assertEqual(method, 'full-resolution')
                if angle == 0:
                    self.assertEqual(method, 'straight-fast-path')

    def test_sparse_and_header_only_evidence_uses_full_resolution(self):
        image = np.full((1800, 1400), 255, dtype=np.uint8)
        self.assertFalse(clearly_straight(image))
        for y in range(30, 300, 15):
            cv2.line(image, (50, y), (1350, y), 0, 2)
        self.assertFalse(clearly_straight(image))
