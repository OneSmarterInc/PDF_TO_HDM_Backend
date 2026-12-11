"""Private stdin/stdout worker. Execute unchanged OCR stages with cached models."""
import contextlib
import gc
import importlib
import json
import os
import pathlib
import queue
import runpy
import sys
import threading
import traceback

ROOT = pathlib.Path(__file__).resolve().parent
SCRIPTS = {'page': 'read_pages.py', 'crop': 'verify_regions.py'}
PREFIX = 'PERSISTENT_OCR:'
os.environ['OCR_ENGINE_CACHE'] = '1'
wire = sys.stdout
requests = queue.Queue(maxsize=1)


def send(value):
    wire.write(PREFIX + json.dumps(value) + '\n')
    wire.flush()


class Output:
    def __init__(self, request_id):
        self.request_id = request_id

    def write(self, value):
        if value:
            send({'id': self.request_id, 'type': 'stdout', 'data': value})
        return len(value)

    def flush(self):
        wire.flush()


def read_requests():
    while True:
        line = sys.stdin.readline(1024 * 1024)
        if not line:
            # Parent died/closed its pipe: stop even if native OCR is still running.
            os._exit(0)
        if not line.endswith('\n'):
            os._exit(1)
        requests.put(line)


def main():
    # On Windows, importing NumPy/native runtimes while another thread blocks
    # on stdin can deadlock in CRT initialization. Load them before the reader.
    for module in ('cv2', 'engine_cache', 'pypdfium2', 'PIL.Image'):
        importlib.import_module(module)
    threading.Thread(target=read_requests, daemon=True).start()
    while True:
        request = json.loads(requests.get())
        request_id = request['id']
        try:
            send({'id': request_id, 'type': 'started', 'pid': os.getpid()})
            script = ROOT / SCRIPTS[request['script']]
            args = request['args']
            if not isinstance(args, list) or not all(isinstance(arg, str) for arg in args):
                raise ValueError('Invalid OCR worker arguments')
            sys.argv = [str(script), *args]
            with contextlib.redirect_stdout(Output(request_id)):
                namespace = runpy.run_path(str(script), run_name='__main__')
                namespace.clear()
                del namespace
                gc.collect()  # Release per-document arrays, PDF handles and script globals.
            send({'id': request_id, 'type': 'done'})
        except BaseException:
            send({'id': request_id, 'type': 'error', 'error': traceback.format_exc()[-32768:]})
            return 1  # A failed process is never reused with partially changed state.


if __name__ == '__main__':
    sys.exit(main())
