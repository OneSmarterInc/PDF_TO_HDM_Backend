import json
import pathlib
import subprocess
import sys
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]


class PageReadyTests(unittest.TestCase):
    def test_page_ready_is_emitted_after_output_and_before_next_inference(self):
        launcher = """
import json, pathlib, runpy, sys, types
folder=pathlib.Path(sys.argv[2])
def read(image):
    number=int(pathlib.Path(image).stem.split('-')[1])
    if number==3:
        assert json.loads((folder/'neural-1.json').read_text()) == []
    print('INFERENCE:'+str(number),flush=True)
    return None,None
sys.modules['engine_cache']=types.SimpleNamespace(get_engine=lambda *a,**k:(read,False))
sys.modules['cv2']=types.SimpleNamespace(setNumThreads=lambda n:None)
script=sys.argv[1]
sys.argv=[script,str(folder),'1','3']
runpy.run_path(script,run_name='__main__')
"""
        with tempfile.TemporaryDirectory() as tmp:
            folder = pathlib.Path(tmp)
            (folder / 'pages.json').write_text(json.dumps([{'number': 1}, {'number': 2}, {'number': 3}]))
            for number in range(1, 4):
                (folder / f'page-{number}.png').write_bytes(bytes([number]))
            result = subprocess.run([sys.executable, '-c', launcher, str(ROOT / 'ocr/read_pages.py'), tmp],
                                    capture_output=True, text=True, check=True)
            events = [line for line in result.stdout.splitlines()
                      if line.startswith(('NEURAL_PAGE_READY:', 'INFERENCE:'))]
            self.assertEqual(events, ['INFERENCE:1', 'NEURAL_PAGE_READY:1',
                                      'INFERENCE:3', 'NEURAL_PAGE_READY:3'])
            self.assertFalse((folder / 'neural-2.json').exists())

            (folder / 'page-3.png').write_bytes((folder / 'page-1.png').read_bytes())
            result = subprocess.run([sys.executable, '-c', launcher, str(ROOT / 'ocr/read_pages.py'), tmp],
                                    capture_output=True, text=True, check=True)
            self.assertNotIn('INFERENCE:3', result.stdout)
            self.assertIn('NEURAL_PAGE_READY:3', result.stdout)
            self.assertEqual((folder / 'neural-1.json').read_bytes(), (folder / 'neural-3.json').read_bytes())
