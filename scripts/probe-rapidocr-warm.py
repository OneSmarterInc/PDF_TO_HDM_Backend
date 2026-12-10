"""Reuse only the page RapidOCR engine in a synthetic subprocess probe."""

from contextlib import redirect_stdout
from functools import lru_cache
from hashlib import sha256
from io import StringIO
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
from time import perf_counter, process_time
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[1]
READER = ROOT / 'ocr' / 'read_pages.py'
FIXTURE = ROOT / 'test' / 'fixtures' / 'legacy-A-digital.pdf'
FIXTURES = {'digital': FIXTURE, 'scan': ROOT/'test'/'fixtures'/'legacy-B-scan.pdf'}
TMP = ROOT / 'tmp'
PREFIX = 'OCR_CHILD_TIMING:'


def serve(folder):
    import rapidocr_onnxruntime
    constructor = lru_cache(maxsize=1)(rapidocr_onnxruntime.RapidOCR)
    with patch.object(rapidocr_onnxruntime, 'RapidOCR', constructor):
        for message in sys.stdin:
            fixture = message.strip()
            if fixture not in FIXTURES:
                raise ValueError('Unexpected probe request')
            page_folder = folder/fixture
            sys.argv = [str(READER), str(page_folder)]
            started, cpu = perf_counter(), process_time()
            log = StringIO()
            with redirect_stdout(log):
                runpy.run_path(str(READER), run_name='__main__')
            profile = next(line[len(PREFIX):] for line in log.getvalue().splitlines()
                           if line.startswith(PREFIX))
            result = dict(timings=json.loads(profile), workerWallMs=(perf_counter()-started)*1000,
                          workerCpuMs=(process_time()-cpu)*1000,
                          outputSha256=sha256((page_folder/'neural-1.json').read_bytes()).hexdigest())
            print(json.dumps(result), flush=True)


def run_requests(folder, fixtures):
    env = {**os.environ, 'OCR_PROFILE': '1', 'OCR_PROFILE_DETAIL': '0', 'OCR_NEURAL_THREADS': '4'}
    launched = perf_counter()
    with subprocess.Popen([sys.executable, __file__, '--child', str(folder)],
                          env=env, text=True, stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE) as child:
        results = []
        for index, fixture in enumerate(fixtures):
            started = launched if index == 0 else perf_counter()
            child.stdin.write(fixture+'\n')
            child.stdin.flush()
            line = child.stdout.readline()
            if not line:
                raise RuntimeError('RapidOCR probe exited without a response')
            results.append({'fixture': fixture, **json.loads(line), 'requestToResponseMs': (perf_counter()-started)*1000})
        child.stdin.close()
        if child.wait(timeout=20):
            raise RuntimeError('RapidOCR probe did not exit cleanly')
    return results


def main():
    TMP.mkdir(exist_ok=True)
    mixed = '--mixed' in sys.argv[1:]
    sequence = ['digital', 'scan', 'digital', 'scan'] if mixed else ['digital']*3
    controls = ['digital', 'scan'] if mixed else ['digital']*2
    with tempfile.TemporaryDirectory(prefix='rapidocr-probe-', dir=TMP) as scratch:
        folder = Path(scratch)
        hashes = {}
        for fixture in dict.fromkeys(sequence):
            page_folder = folder/fixture
            page_folder.mkdir()
            source = FIXTURES[fixture]
            hashes[fixture] = sha256(source.read_bytes()).hexdigest()
            subprocess.run([sys.executable, str(ROOT/'ocr'/'render_pdf.py'), str(source), str(page_folder)],
                           check=True, env={**os.environ, 'OCR_PROFILE': '0', 'OCR_LIMIT_OPENCV_THREADS': '0'})
        retained = run_requests(folder, sequence)
        fresh = [run_requests(folder, [fixture])[0] for fixture in controls]
        parity = all(len({trial['outputSha256'] for trial in fresh + retained if trial['fixture']==fixture}) == 1
                     for fixture in hashes)
        report = dict(fixtureSha256=hashes, fresh=fresh,
                      retained=retained, exactTokenParity=parity)
        filename = 'rapidocr-warm-mixed-probe.json' if mixed else 'rapidocr-warm-probe.json'
        (TMP/filename).write_text(json.dumps(report, indent=2)+'\n', encoding='utf-8')
        if not parity:
            raise RuntimeError('Warm and fresh RapidOCR outputs differed')
        print('Warm probe completed with exact token parity')


if __name__ == '__main__':
    if len(sys.argv) == 3 and sys.argv[1] == '--child':
        serve(Path(sys.argv[2]))
    else:
        main()
