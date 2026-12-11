import json
import pathlib
import shutil
import subprocess
import sys
import tempfile
import unittest
import cv2
import pypdfium2 as pdfium


ROOT = pathlib.Path(__file__).resolve().parents[1]


class OvisCropStreamTests(unittest.TestCase):
    def test_original_crop_is_ready_before_rapid_ocr_reads_it(self):
        launcher = """
import pathlib
import runpy
import sys
import types

class RapidOCR:
    def __init__(self, **_):
        pass

    def __call__(self, image, **_):
        assert (pathlib.Path(sys.argv[1]) / 'ovis-zoom-1-0.png').is_file()
        print('RAPID_READ', flush=True)
        return None, None

sys.modules['rapidocr_onnxruntime'] = types.SimpleNamespace(RapidOCR=RapidOCR)
script = pathlib.Path(sys.argv.pop(1))
sys.path.insert(0, str(script.parent))
runpy.run_path(str(script), run_name='__main__')
"""
        with tempfile.TemporaryDirectory() as directory:
            folder = pathlib.Path(directory)
            shutil.copyfile(ROOT / 'test/fixtures/legacy-A-digital.pdf', folder / 'input.pdf')
            with pdfium.PdfDocument(folder / 'input.pdf') as pdf:
                page = pdf[0]
                width_pt, height_pt = page.get_size()
            (folder / 'pages.json').write_text(json.dumps([{'width': width_pt, 'height': height_pt}]))
            fields = [{'page': 1, 'index': 0, 'label': 'Insured ID', 'ovis': True,
                       'bbox': {'x0': 20, 'y0': 90, 'x1': 200, 'y1': 120}}]
            (folder / 'fields.json').write_text(json.dumps(fields))
            result = subprocess.run(
                [sys.executable, '-c', launcher, str(ROOT / 'ocr/verify_regions.py'),
                 directory, str(folder / 'fields.json'), str(folder / 'readings.json')],
                capture_output=True, text=True, timeout=30, check=True,
            )
            crop_event, first_read, second_read, library_event = result.stdout.splitlines()[:4]
            self.assertEqual(json.loads(crop_event.removeprefix('OVIS_CROP:')),
                             {'page': 1, 'index': 0, 'file': 'ovis-zoom-1-0.png'})
            self.assertEqual([first_read, second_read], ['RAPID_READ', 'RAPID_READ'])
            self.assertEqual(json.loads(library_event.removeprefix('FIELD_RESULT:'))['index'], 0)
            model_image = cv2.imread(str(folder / 'ovis-zoom-1-0.png'), cv2.IMREAD_GRAYSCALE)
            self.assertIsNotNone(model_image)
            height, width = model_image.shape
            self.assertLessEqual(width, 640)
            self.assertLessEqual(height, 128)
            raster_scale = min(8, 6600 / max(width_pt, height_pt))
            original_ratio = (180 * raster_scale + 24) / (30 * raster_scale + 24)
            self.assertAlmostEqual(width / height, original_ratio, delta=0.04)

            # New mode starts Tesseract from the exact same crop bytes, before
            # either RapidOCR variant. Legacy event order above remains intact.
            original_crops = {name: (folder / name).read_bytes() for name in
                              ('zoom-1-0.png', 'small-zoom-1-0.png', 'ovis-zoom-1-0.png')}
            (folder / 'fields.json').write_text(json.dumps([{**fields[0], 'parallelReaders': True}]))
            parallel = subprocess.run(
                [sys.executable, '-c', launcher, str(ROOT / 'ocr/verify_regions.py'),
                 directory, str(folder / 'fields.json'), str(folder / 'parallel.json')],
                capture_output=True, text=True, timeout=30, check=True,
            )
            lines = parallel.stdout.splitlines()
            self.assertTrue(lines[0].startswith('OVIS_CROP:'))
            self.assertTrue(lines[1].startswith('TESSERACT_CROP:'))
            self.assertEqual(lines[2:4], ['RAPID_READ', 'RAPID_READ'])
            self.assertTrue(lines[4].startswith('FIELD_RESULT:'))
            for name, content in original_crops.items():
                self.assertEqual((folder / name).read_bytes(), content)
            self.assertEqual(json.loads((folder / 'parallel.json').read_text())[0]['text'],
                             json.loads((folder / 'readings.json').read_text())[0]['text'])

            # Verify that a partial batch is flushed and its row pixels stay intact.
            fields = [{**fields[0], 'index': index, 'ovis': 'composite'} for index in range(2)]
            (folder / 'fields.json').write_text(json.dumps(fields))
            result = subprocess.run(
                [sys.executable, '-c', launcher, str(ROOT / 'ocr/verify_regions.py'),
                 directory, str(folder / 'fields.json'), str(folder / 'readings.json')],
                capture_output=True, text=True, timeout=30, check=True,
            )
            batch_line = next(line for line in result.stdout.splitlines() if line.startswith('OVIS_BATCH:'))
            batch = json.loads(batch_line.removeprefix('OVIS_BATCH:'))
            self.assertEqual([(crop['index'], crop['id']) for crop in batch['crops']], [(0, '1'), (1, '2')])
            composite = cv2.imread(str(folder / batch['file']), cv2.IMREAD_GRAYSCALE)
            self.assertEqual(composite.shape, (2 * (height + 12), 688))
            for index, crop in enumerate(batch['crops']):
                original = cv2.imread(str(folder / crop['file']), cv2.IMREAD_GRAYSCALE)
                top = index * (height + 12)
                self.assertTrue((composite[top+6:top+6+height, 44:44+width] == original).all())
                self.assertLess(composite[top:top+height, :42].min(), 255)


if __name__ == '__main__':
    unittest.main()
