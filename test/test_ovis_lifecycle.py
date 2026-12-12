"""Lifecycle tests use a tiny HTTP child process, not actual Ovis weights."""
import http.client
import importlib.util
import json
import pathlib
import socket
import sys
import threading
import time
import unittest
from http.server import ThreadingHTTPServer

spec = importlib.util.spec_from_file_location('lazy_server', pathlib.Path(__file__).resolve().parents[1] / 'deploy/ovis/lazy_server.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

FAKE = '''
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer
class Handler(BaseHTTPRequestHandler):
 def log_message(self, *args): pass
 def do_GET(self):
  self.send_response(200); self.end_headers(); self.wfile.write(b'{"status":"ok"}')
 def do_POST(self):
  body=self.rfile.read(int(self.headers['Content-Length']))
  self.send_response(200); self.end_headers(); self.wfile.write(body)
HTTPServer(('127.0.0.1',int(sys.argv[1])),Handler).serve_forever()
'''


class LifecycleTests(unittest.TestCase):
    def setUp(self):
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            port = sock.getsockname()[1]
        self.model = module.ModelService([sys.executable, '-c', FAKE, str(port)], port=port, idle_seconds=0.02, load_seconds=5)
        self.addCleanup(self.model.close)

    def gateway(self):
        server = ThreadingHTTPServer(('127.0.0.1', 0), module.handler_for(self.model))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        return http.client.HTTPConnection('127.0.0.1', server.server_port, timeout=10)

    def test_health_does_not_load_model(self):
        connection = self.gateway()
        self.addCleanup(connection.close)
        for path in ['/health', '/v1/models']:
            connection.request('GET', path)
            response = connection.getresponse()
            self.assertEqual(response.status, 200)
            response.read()
        self.assertIsNone(self.model.process)

    def test_reuse_unload_and_reload(self):
        with self.model.use():
            first = self.model.process
        with self.model.use():
            self.assertIs(self.model.process, first)
            time.sleep(0.04)
            self.model.reap()
            self.assertIsNone(first.poll(), 'Active inference must not be killed')
        time.sleep(0.04)
        self.model.reap()
        self.assertIsNotNone(first.poll(), 'Idle model process must exit')
        self.assertIsNone(self.model.process)
        with self.model.use():
            self.assertNotEqual(self.model.process.pid, first.pid)

    def test_gateway_forwards_request_unchanged(self):
        connection = self.gateway()
        self.addCleanup(connection.close)
        body = json.dumps({'model': 'ovisocr3', 'messages': [], 'stream': False})
        connection.request('POST', '/v1/chat/completions', body, {'Content-Type': 'application/json'})
        response = connection.getresponse()
        self.assertEqual(response.status, 200)
        self.assertEqual(response.read().decode(), body)
        self.assertTrue(self.model.loaded())

    def test_failed_start_is_not_a_successful_reading(self):
        self.model.command = [sys.executable, '-c', 'raise SystemExit(1)']
        connection = self.gateway()
        self.addCleanup(connection.close)
        connection.request('POST', '/v1/chat/completions', '{}')
        response = connection.getresponse()
        self.assertEqual(response.status, 503)
        response.read()
        self.assertEqual(self.model.active, 0)

    def test_shutdown_releases_model_and_prevents_reload(self):
        with self.model.use():
            process = self.model.process
        self.model.close()
        self.assertIsNotNone(process.poll())
        with self.assertRaises(RuntimeError):
            with self.model.use():
                pass

    def test_queued_request_prevents_idle_unload(self):
        entered = threading.Event()
        release = threading.Event()
        with self.model.use():
            process = self.model.process
            def queued():
                with self.model.use():
                    entered.set()
                    release.wait(5)
            thread = threading.Thread(target=queued)
            thread.start()
            deadline = time.monotonic() + 5
            while self.model.active < 2 and time.monotonic() < deadline:
                time.sleep(0.01)
            self.assertEqual(self.model.active, 2)
        try:
            self.assertTrue(entered.wait(5))
            time.sleep(0.04)
            self.model.reap()
            self.assertIs(self.model.process, process)
            self.assertIsNone(process.poll())
        finally:
            release.set()
            thread.join(5)

    def test_load_timeout_reaps_child(self):
        self.model.command = [sys.executable, '-c', 'import time; time.sleep(30)']
        self.model.load_seconds = 0.1
        with self.assertRaises(TimeoutError):
            with self.model.use():
                pass
        self.assertIsNone(self.model.process)
        self.assertEqual(self.model.active, 0)


if __name__ == '__main__':
    unittest.main()
