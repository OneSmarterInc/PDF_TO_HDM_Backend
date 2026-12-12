"""Loopback Ovis gateway: health checks never load model weights."""
import contextlib
import http.client
import json
import os
import signal
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


class ModelService:
    def __init__(self, command, port=8086, idle_seconds=60, load_seconds=120):
        self.command, self.port = command, port
        self.idle_seconds, self.load_seconds = idle_seconds, load_seconds
        self.lock = threading.RLock()
        self.inference = threading.Lock()
        self.process = None
        self.active = 0
        self.last_used = time.monotonic()
        self.closed = False

    def loaded(self):
        return self.process is not None and self.process.poll() is None

    def _stop(self):
        process, self.process = self.process, None
        if process is not None:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    process.kill()
            process.wait()

    def _start(self):
        if self.loaded():
            return
        self.process = subprocess.Popen(self.command, stdin=subprocess.DEVNULL)
        deadline = time.monotonic() + self.load_seconds
        while time.monotonic() < deadline:
            if not self.loaded():
                raise RuntimeError('Model process exited during loading')
            connection = http.client.HTTPConnection('127.0.0.1', self.port, timeout=1)
            try:
                connection.request('GET', '/health')
                response = connection.getresponse()
                if response.status == 200:
                    response.read()
                    return
            except (OSError, http.client.HTTPException):
                pass
            finally:
                connection.close()
            time.sleep(0.1)
        self._stop()
        raise TimeoutError('Model loading timed out')

    @contextlib.contextmanager
    def use(self):
        with self.lock:
            if self.closed:
                raise RuntimeError('Model service is stopping')
            self.active += 1  # Includes queued requests: no unload between them.
        try:
            with self.inference:
                with self.lock:
                    if self.closed:
                        raise RuntimeError('Model service is stopping')
                    self._start()
                yield
        finally:
            with self.lock:
                self.active -= 1
                self.last_used = time.monotonic()

    def reap(self):
        with self.lock:
            if not self.active and time.monotonic() - self.last_used >= self.idle_seconds:
                self._stop()

    def close(self):
        with self.lock:
            self.closed = True
            self._stop()


def handler_for(model):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass  # Do not log request bodies or model readings.

        def reply(self, status, data):
            body = json.dumps(data).encode()
            self.send_response(status)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            if self.path == '/health':
                self.reply(200, {'status': 'ok', 'modelLoaded': model.loaded()})
            elif self.path == '/v1/models':
                self.reply(200, {'object': 'list', 'data': [{'id': 'ovisocr3', 'object': 'model'}]})
            else:
                self.reply(404, {'error': 'Not found'})

        def do_POST(self):
            if self.path != '/v1/chat/completions':
                self.reply(404, {'error': 'Not found'})
                return
            try:
                length = int(self.headers.get('Content-Length', '0'))
                if not 0 < length <= 32 * 1024 * 1024:
                    self.reply(413, {'error': 'Invalid request size'})
                    return
                self.connection.settimeout(30)
                body = self.rfile.read(length)
                if len(body) != length:
                    raise ValueError('Incomplete request')
                payload = json.loads(body)
                if not isinstance(payload, dict) or payload.get('stream'):
                    self.reply(400, {'error': 'Only non-streaming OCR requests are supported'})
                    return
            except (ValueError, OSError):
                self.reply(400, {'error': 'Invalid request'})
                return
            try:
                with model.use():
                    connection = http.client.HTTPConnection('127.0.0.1', model.port, timeout=60)
                    try:
                        connection.request('POST', self.path, body, {'Content-Type': 'application/json'})
                        response = connection.getresponse()
                        result = response.read()
                        self.send_response(response.status)
                        self.send_header('Content-Type', 'application/json')
                        self.send_header('Content-Length', str(len(result)))
                        self.end_headers()
                        self.wfile.write(result)
                    except (OSError, http.client.HTTPException):
                        # A timed-out upstream may still be doing native inference.
                        # Stop it before another queued request can reuse the model.
                        with model.lock:
                            model._stop()
                        raise
                    finally:
                        connection.close()
            except (OSError, RuntimeError, http.client.HTTPException):
                # Never report an inference failure as a successful reading.
                try:
                    self.reply(503, {'error': 'Local model unavailable; retry shortly'})
                except OSError:
                    pass
    return Handler


def main():
    idle = int(os.environ.get('OVIS_IDLE_SECONDS', '60'))
    if idle < 1 or idle > 3600:
        raise ValueError('OVIS_IDLE_SECONDS must be between 1 and 3600')
    if len(sys.argv) < 2:
        raise ValueError('Model server command required')
    model = ModelService(sys.argv[1:], idle_seconds=idle)
    server = ThreadingHTTPServer(('127.0.0.1', 8085), handler_for(model))
    stopped = threading.Event()

    def reap():
        while not stopped.wait(1):
            model.reap()

    def stop(_signum, _frame):
        stopped.set()
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    threading.Thread(target=reap, daemon=True).start()
    try:
        server.serve_forever()
    finally:
        stopped.set()
        model.close()
        server.server_close()


if __name__ == '__main__':
    main()
