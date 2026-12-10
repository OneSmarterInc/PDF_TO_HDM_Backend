"""Start OvisOCR3 and the QA load driver from one constrained parent."""
import pathlib
import subprocess
import sys
import time
import urllib.request


def main():
    mode, results, model_path, node = sys.argv[1:]
    results = pathlib.Path(results)
    runtime = pathlib.Path(model_path).parent.parent
    model_args = [
        model_path, '--model', str(runtime / 'OvisOCR3-Q8_0.gguf'), '--mmproj',
        str(runtime / 'mmproj-OvisOCR3-F16.gguf'), '--alias', 'ovisocr3', '--host', '127.0.0.1',
        '--port', '8085', '--ctx-size', '8192', '--parallel', '2', '--cont-batching',
        '--reasoning', 'off', '--threads', '2', '--threads-batch', '2', '--n-gpu-layers', '0',
        '--cache-ram', '0', '--no-webui', '--cors-origins', 'localhost',
    ]
    with (
        (results / f'{mode}.model.stdout.log').open('wb') as model_out,
        (results / f'{mode}.model.stderr.log').open('wb') as model_err,
    ):
        server = subprocess.Popen(model_args, stdout=model_out, stderr=model_err)
        try:
            (results / f'{mode}.model.pid').write_text(str(server.pid), encoding='ascii')
            for _ in range(90):
                if server.poll() is not None:
                    raise RuntimeError(f'Model server exited with status {server.returncode}')
                try:
                    with urllib.request.urlopen('http://127.0.0.1:8085/health', timeout=1) as response:
                        if response.status == 200:
                            break
                except OSError:
                    time.sleep(1)
            else:
                raise RuntimeError('Model server did not become ready')
            with (
                (results / f'{mode}.driver.stdout.log').open('wb') as driver_out,
                (results / f'{mode}.driver.stderr.log').open('wb') as driver_err,
            ):
                return subprocess.call([
                    node, 'tmp/ovis-runtime/isolated-bench.cjs', f'--independent-load=soak-{mode}',
                    f'--report={results / (mode + ".json")}',
                ], stdout=driver_out, stderr=driver_err)
        finally:
            if server.poll() is None:
                server.terminate()
                server.wait(timeout=15)


if __name__ == '__main__':
    sys.exit(main())
