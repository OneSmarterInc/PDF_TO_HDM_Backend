#!/bin/sh
set -eu
exec python3 /opt/ovis/lazy_server.py /opt/ovis/bin/llama-server \
  --model /opt/ovis/models/OvisOCR3-Q8_0.gguf \
  --mmproj /opt/ovis/models/mmproj-OvisOCR3-F16.gguf \
  --alias ovisocr3 --host 127.0.0.1 --port 8086 \
  --ctx-size 8192 --parallel 1 --cont-batching --threads 2 --threads-batch 2 \
  --n-gpu-layers 0 --cache-ram 0 --reasoning off --no-webui
