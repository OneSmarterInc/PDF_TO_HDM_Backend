import pathlib
import sys
import tempfile
import threading
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / 'ocr'))
from field_sequence import wait_for_comparison


class FieldSequenceTests(unittest.TestCase):
    def test_next_field_waits_for_comparison_and_consumes_gate(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = pathlib.Path(tmp)
            advanced = threading.Event()
            thread = threading.Thread(target=lambda: (wait_for_comparison(folder, 1, 0, timeout=1), advanced.set()))
            thread.start()
            self.assertFalse(advanced.wait(0.05))
            (folder / 'field-complete-1-0.json').write_text('1')
            thread.join(2)
            self.assertTrue(advanced.is_set())
            self.assertFalse((folder / 'field-complete-1-0.json').exists())

    def test_missing_gate_times_out_instead_of_silently_advancing(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(TimeoutError):
                wait_for_comparison(pathlib.Path(tmp), 1, 0, timeout=0.01)

    def test_gate_identity_cannot_escape_workspace(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(ValueError):
                wait_for_comparison(pathlib.Path(tmp), '../bad', 0)


if __name__ == '__main__':
    unittest.main()
