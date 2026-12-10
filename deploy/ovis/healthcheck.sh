#!/bin/sh
set -eu
curl --fail --silent --max-time 2 http://127.0.0.1:8085/health | jq -e '.status == "ok"' >/dev/null
curl --fail --silent --max-time 2 http://127.0.0.1:8085/v1/models | jq -e 'any(.data[]; .id == "ovisocr3")' >/dev/null
