import json
import pathlib
import shutil
import subprocess
import sys
import tempfile
import unittest
import pypdfium2 as pdfium

ROOT = pathlib.Path(__file__).resolve().parents[1]

class IdenticalCropVariants(unittest.TestCase):
    def test_identical_pixels_reuse_one_inference_but_keep_two_variant_entries(self):
        launcher = """
import pathlib, runpy, sys, types
def read(image, **kwargs):
    print('INFERENCE', flush=True)
    return [('SAME', .99)], None
sys.modules['engine_cache'] = types.SimpleNamespace(get_engine=lambda *a, **k: (read, False))
script = sys.argv.pop(1)
sys.path.insert(0, str(pathlib.Path(script).parent))
runpy.run_path(script, run_name='__main__')
"""
        with tempfile.TemporaryDirectory() as tmp:
            folder=pathlib.Path(tmp)
            shutil.copyfile(ROOT/'test/fixtures/legacy-A-digital.pdf',folder/'input.pdf')
            with pdfium.PdfDocument(folder/'input.pdf') as pdf:
                page=pdf[0]
                width,height=page.get_size()
                page.close()
            (folder/'pages.json').write_text(json.dumps([{'width':width,'height':height}]))
            (folder/'fields.json').write_text(json.dumps([{'page':1,'index':0,'label':'Insured ID','ovis':'single',
                'bbox':{'x0':0,'y0':0,'x1':5,'y1':5}}]))
            result=subprocess.run([sys.executable,'-c',launcher,str(ROOT/'ocr/verify_regions.py'),tmp,
                str(folder/'fields.json'),str(folder/'out.json')],capture_output=True,text=True,check=True,timeout=30)
            self.assertEqual(result.stdout.splitlines().count('INFERENCE'),1)
            evidence=json.loads((folder/'out.json').read_text())[0]['variants']
            self.assertEqual(len(evidence),2)
            self.assertEqual([v['text'] for v in evidence],['SAME','SAME'])
            self.assertEqual(evidence[0]['confidence'],evidence[1]['confidence'])
            self.assertEqual(evidence[1]['durationMs'],0)
