import pathlib
import sys
import unittest
import numpy as np
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / 'ocr'))
from crop_layout import single_line_crop


class CropLayoutTests(unittest.TestCase):
    def test_single_line_preserves_pixels_and_drops_only_outer_space(self):
        image=np.full((80,300),255,dtype=np.uint8)
        image[30:45,20:190]=0
        image[0,:]=0
        image[-1,:]=0
        cropped=single_line_crop(image)
        self.assertIsNotNone(cropped)
        self.assertTrue(np.array_equal(cropped, image[27:48]))

    def test_multiline_and_blank_crops_keep_detector(self):
        image=np.full((80,300),255,dtype=np.uint8)
        self.assertIsNone(single_line_crop(image))
        image[10:25,20:190]=0
        image[40:55,20:190]=0
        self.assertIsNone(single_line_crop(image))

if __name__=='__main__':
    unittest.main()
