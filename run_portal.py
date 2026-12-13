"""Supervise Django/Waitress and the private OCR child in one deployment unit."""
import os
import secrets
import signal
import subprocess
import sys
import threading
from pathlib import Path
from dotenv import load_dotenv

ROOT=Path(__file__).resolve().parent
load_dotenv(ROOT/'.env',override=False)
os.environ.setdefault('OCR_WORKER_TOKEN',secrets.token_hex(32))
os.environ.setdefault('OCR_WORKER_PORT',str(int(os.getenv('PORT','4317'))+2))
os.environ.setdefault('PYTHON_PATH',sys.executable)
os.environ.setdefault('DJANGO_SETTINGS_MODULE','backend.settings')
if os.getenv('OCR_LOW_MEMORY')=='1' and os.name=='posix' and 'MALLOC_ARENA_MAX' not in os.environ and __name__=='__main__':
    # glibc reads this at process start. Fewer arenas keep the 12 API threads from holding freed memory.
    os.environ['MALLOC_ARENA_MAX']='2'
    os.execv(sys.executable,[sys.executable,*sys.argv])
if os.getenv('OCR_LOW_MEMORY')=='1' and 'max-old-space-size' not in os.getenv('NODE_OPTIONS',''):
    # Small hosts: make the OCR worker collect garbage early. Its JavaScript heap stays below 128 MB.
    os.environ['NODE_OPTIONS']=(os.getenv('NODE_OPTIONS','')+' --max-old-space-size=128').strip()

def main():
    from backend.wsgi import application
    from waitress import create_server, wasyncore
    from django.conf import settings
    from backend.db import query
    from backend.security import LOCAL_READER_ID
    if settings.LOCAL_READER:
        query("""INSERT INTO users (id, username, full_name, role, password_hash, must_change_password)
                 VALUES (%s, 'local_reader', 'Local workspace', 'user', '!', false)
                 ON CONFLICT (id) DO NOTHING""", [LOCAL_READER_ID])
    sockets = {}
    server=create_server(application,host=os.getenv('HOST','127.0.0.1'),port=int(os.getenv('PORT','4317')),threads=12,max_request_body_size=31*1024*1024,clear_untrusted_proxy_headers=False,map=sockets)
    try:
        worker = subprocess.Popen([os.getenv('NODE_BINARY', 'node'), 'ocr/ocr-worker.mjs'], cwd=ROOT,
                                  env=os.environ.copy(), creationflags=subprocess.CREATE_NO_WINDOW if os.name=='nt' else 0)
    except OSError:
        server.close()
        raise
    stopping=threading.Event()
    worker_failed = threading.Event()
    def request_stop(*_):
        stopping.set()
    def monitor():
        worker.wait()
        if not stopping.is_set():
            worker_failed.set()
            print('OCR worker exited; stopping portal for safe restart.',file=sys.stderr)
            stopping.set()
    threading.Thread(target=monitor,daemon=True).start()
    signal.signal(signal.SIGTERM,request_stop);signal.signal(signal.SIGINT,request_stop)
    print('PDF Extractor HDM (React + Django) ready on '+os.getenv('HOST','127.0.0.1')+':'+os.getenv('PORT','4317'),flush=True)
    try:
        while sockets and not stopping.is_set():
            wasyncore.loop(timeout=1, map=sockets, count=1)
    finally:
        stopping.set()
        wasyncore.close_all(sockets, ignore_all=True)
        if worker.poll() is None:
            worker.terminate()
            try:
                worker.wait(timeout=95)
            except subprocess.TimeoutExpired:
                worker.kill()
                worker.wait()
        server.task_dispatcher.shutdown()
    return 1 if worker_failed.is_set() else 0

if __name__=='__main__': sys.exit(main())
