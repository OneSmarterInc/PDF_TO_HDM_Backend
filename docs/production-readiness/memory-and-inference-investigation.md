# PDF memory and OvisOCR3 investigation

`single` remains the production default. `independent` remains opt-in. The investigation covers local Windows runs and does not establish Fargate readiness.

## Confirmed causes

- **llama.cpp RAM prompt cache.** The original model launch let an 8,192-MiB prompt cache compete with the full 8,192-MiB portal and model job. An isolated run used the same model build, the same 2-CPU and 8-GiB limits, and generated 24 distinct field-crop requests without a portal or database. The server reported 23 cached prompt states using 927 MiB. Its process private memory increased by 943 MiB from request 1 to request 24. The debug log shows the server copying model state and checkpoints for old prompts. [Original soak](../ocr-capped-soak-test.md) · [Model build source](https://github.com/ggml-org/llama.cpp/blob/7b9a6d7ec/tools/server/server-context.cpp)
- **Model timeouts under overlap.** The original 30-second HTTP deadline included backend slot waiting. The original server log shows three pairs of cancellations in `independent`, including a second request that launched about 13 seconds after the first and cancelled about a second after it. Cancelled requests continued occupying one or both slots for roughly 9–11 seconds. Completed requests had a p99 model duration of 8.6 seconds in `single` and 12.0 seconds in `independent`. The logs establish queueing and delayed cancellation under concurrent CPU inference. They do not attribute the longest individual evaluations to a specific model kernel.
- **Document failure near the memory cap.** The original failures reached page OCR and stopped before the field stage. Their page-reader exit reason was not retained, so the exact failing allocation or error is unconfirmed. New QA profiles capture the RapidOCR page process exit classification.

## Resource ownership

| Component | Lifetime and cleanup |
| --- | --- |
| PDFium and Pillow | A render subprocess owns PDF documents, pages, bitmaps, and previews. It now closes native and image resources as each page finishes, including when rendering raises an exception. A field subprocess owns its own PDF and enlarged image. It closes the native page and bitmap before building the BGR array, releases intermediate PIL images and keeps only the current enlarged page. |
| RapidOCR and Tesseract | RapidOCR ONNX sessions are subprocess-local and exit after page or crop work. One Tesseract.js worker per configured document slot stays warm across successes. The portal terminates that worker after errors, cancellations and shutdown. |
| Model and crop queues | llama.cpp loads the model once. The documented launch disables the cross-request RAM prompt cache with `--cache-ram 0`. Inference admission is shared across slots. It allows one request in `single` and two in `independent`. Each lane can queue at most one request behind that gate, before it loads image bytes or starts the HTTP deadline. A cancelled waiter leaves the queue. |
| HTTP responses | Local Ovis now has a finite 60-second HTTP deadline to cover the observed CPU stalls. The configured remote reader retains its 30-second deadline. Failed HTTP response bodies are cancelled. A deadline, cancellation or incomplete model response cannot pass verification. |
| Working data | The worker stores transient previews and crops in a document scratch directory, removes it in the slot finalizer, and releases the document reference before reporting cleanup memory. It records reader results only under the existing document commit and review rules. |
| PostgreSQL | The Node worker retains a bounded pool and an advisory-lock connection. Transactions release pooled clients in `finally`. Django uses managed cursor contexts and a 60-second connection lifetime. No code change was made to admission, persisted results, duplicate detection, or retry state transitions. |

## Validation

The before-and-after comparison uses the original 36 PDFs per mode in the same six waves. The original fixtures and job traces are retained under `tmp/ocr-capped-soak`. To rerun with those exact input bytes, execute `./scripts/ocr-soak.ps1 -OutputDirectory tmp/ocr-memory-study/after -FixtureDirectory tmp/ocr-capped-soak/fixtures` from the repository.

The 24-crop cache test increased model private memory from 1,057 to 2,000 MiB with the default RAM cache and from 1,058 to 1,069 MiB with `--cache-ram 0`. All 24 raw replies matched across those two arms. The model stayed initialized until each arm ended. [Per-request probe samples](../../tmp/ocr-memory-study/probe.ndjson)

72 Node tests, ten Python OCR tests, 17 Django tests, lint, type checking, the production build and the local PostgreSQL regression passed. The matched bulk soak and all six local fault-injection cases subsequently finished. [Final soak and recovery assessment](final-soak-and-recovery-assessment.md)
