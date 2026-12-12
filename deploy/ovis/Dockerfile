ARG BASE_IMAGE=ubuntu:24.04
FROM ${BASE_IMAGE}

# Supply the approved Linux x86_64 server build and its shared libraries.
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl jq python3 libgomp1 libstdc++6 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/ovis
COPY artifacts/bin/ ./bin/
COPY artifacts/OvisOCR3-Q8_0.gguf artifacts/mmproj-OvisOCR3-F16.gguf ./models/
RUN cd models && printf '%s\n' \
    '11af29712f08d7f76e6ec06e25d368cc5e25259d51d9fe6cf5ddbb9f1b894ca6  OvisOCR3-Q8_0.gguf' \
    '698d199cf44ff10f99825bbd71ad9715e03a6cf7ad041c8ec1db979bfce905cd  mmproj-OvisOCR3-F16.gguf' | sha256sum -c -
COPY start-ovis.sh healthcheck.sh lazy_server.py ./
RUN chmod 0555 ./bin/llama-server ./start-ovis.sh ./healthcheck.sh
ENV LD_LIBRARY_PATH=/opt/ovis/bin HOME=/tmp
USER 10001:10001
ENTRYPOINT ["/opt/ovis/start-ovis.sh"]
