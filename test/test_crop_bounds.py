import unittest

import numpy as np

from ocr.crop_bounds import refine_box


class CropBoundsTests(unittest.TestCase):
    def setUp(self):
        self.page = np.full((4200, 640), 255, np.uint8)
        self.box = (100, 100, 360, 150)

    def line(self, start, count, y=120):
        for i in range(count):
            x = start + i * 18
            self.page[y:y + 26, x:x + 13] = 0

    def test_npi_recovers_leading_digit_and_lower_edge_without_changing_page(self):
        self.line(87, 10, 127)
        original = self.page.copy()
        for label in ('Billing provider NPI', 'Service facility NPI', 'Rendering provider ID'):
            left, top, right, bottom = refine_box(self.page, self.box, label, 'professional')
            self.assertLessEqual(left, 87)
            self.assertGreaterEqual(right, 262)
            self.assertLessEqual(top, 127)
            self.assertGreaterEqual(bottom, 153)
        np.testing.assert_array_equal(self.page, original)

    def test_never_infer_digit_from_wrong_length(self):
        for count in (0, 9, 11):
            self.line(100, count)
            self.assertEqual(refine_box(self.page, self.box, 'Rendering provider ID',
                                        'professional'), self.box)

    def test_ambiguous_npi_runs_keep_original(self):
        self.line(100, 10)
        self.line(340, 10)
        box = (100, 100, 550, 150)
        self.assertEqual(refine_box(self.page, box, 'Billing provider NPI', 'legacy'), box)

    def test_caption_is_outside_the_value(self):
        self.line(100, 8)
        self.page[101:113, 115:128] = 0
        self.page[101:113, 132:145] = 0
        left, top, right, bottom = refine_box(self.page, self.box, 'Patient name', 'professional')
        self.assertTrue(113 <= top <= 120 and left <= 100 and right >= 239 and bottom >= 146)

    def test_remit_adjacent_rows_only_trim_overlapping_amount(self):
        self.line(150, 6)
        self.line(160, 5, 85)
        label = 'Adjustment amount'
        self.assertEqual(refine_box(self.page, self.box, label, 'payment'), self.box)
        left, top, right, bottom = refine_box(self.page, self.box, label, 'payment', True)
        self.assertTrue(111 <= top <= 120 and bottom >= 146)
        self.assertEqual((left, right), (100, 360))

    def test_preserve_negative_sign_and_long_amount(self):
        self.line(210, 6)
        self.page[120:138, 105:116] = 0
        self.page[130:133, 180:200] = 0
        self.assertEqual(refine_box(self.page, self.box, 'Total charge', 'professional'), self.box)
        self.page.fill(255)
        self.line(100, 12)
        self.assertEqual(refine_box(self.page, self.box, 'Total charge', 'professional'), self.box)

    def test_fallback_on_multiline_unknown_blank_or_unrelated_fields(self):
        for label, layout in [('Patient name', 'hospital'), ('Billing address', 'hospital'),
                              ('Charge', 'professional'), ('Patient name', 'unknown')]:
            self.assertEqual(refine_box(self.page, self.box, label, layout), self.box)
            self.line(100, 4)

    def test_page_boundary(self):
        self.line(0, 10, 15)
        left, top, right, bottom = refine_box(self.page, (0, 0, 200, 50),
                                              'Billing provider NPI', 'professional')
        self.assertEqual(left, 0)
        self.assertTrue(0 <= top <= 15 and 175 <= right <= 640 and bottom >= 41)

    def test_hospital_split_requires_clear_gap_and_shared_token(self):
        self.line(120, 7)
        self.page[120:146, 200:204] = 0
        self.assertEqual(refine_box(self.page, self.box, 'CPT / HCPCS', 'hospital'), self.box)
        self.page.fill(255)
        self.line(120, 5)
        self.line(216, 2)
        code = refine_box(self.page, self.box, 'CPT / HCPCS', 'hospital', shared_procedure=True)
        modifier = refine_box(self.page, self.box, 'Modifiers', 'hospital', shared_procedure=True)
        self.assertTrue(205 <= code[2] < modifier[0] <= 216)
        self.page[125:130, 204:217] = 0
        self.assertEqual(refine_box(self.page, self.box, 'Modifiers', 'hospital',
                                    shared_procedure=True), self.box)

    def test_qualifier_above_legend_preserved(self):
        box = (100, 100, 200, 200)
        self.line(120, 2, 108)
        for x, width in [(109, 20), (136, 21), (165, 6)]:
            self.page[173:199, x:x+width] = 0
        self.assertEqual(refine_box(self.page, box, 'ID qualifier', 'professional'),
                         (100, 100, 200, 165))
        self.page[150:180,140:145] = 0
        self.assertEqual(refine_box(self.page, box, 'ID qualifier', 'professional'), box)

    def test_provider_address_keeps_three_full_lines(self):
        box = (100, 100, 600, 300)
        for y in (145,195,245):
            self.line(110, 12, y)
        self.line(360, 7, 100)
        adjusted = refine_box(self.page, box, 'Billing provider', 'professional')
        self.assertTrue(126 <= adjusted[1] < 145 and adjusted[3]==300)
        self.line(110, 5, 100)
        self.assertEqual(refine_box(self.page, box, 'Billing provider', 'professional'), box)

    def test_no_shortening_extended_zip(self):
        self.line(101, 9)
        self.assertEqual(refine_box(self.page, self.box, 'ZIP code', 'hospital'), self.box)
