# Persistent OCR workers: local trial

Date: 11 December 2026. Benchmarked locally; source publication authorized after
the trial. No AWS deployment was performed.

## Implementation

`OCR_PERSISTENT_WORKERS=1` keeps RapidOCR's Python processes and model instances alive between jobs. Tesseract already remained loaded in the existing coordinator. The configured AI reader is unchanged.

Each document slot lazily creates one page-reading process and up to `OCR_FIELD_PROCESSES` crop-reading processes. The existing field-process limit is retained. Page and crop workers are separate because their model settings and OpenCV settings differ. Models are reused only for the same role and settings. No document result or crop reading is cached.

The workers execute the existing page and crop scripts with fresh per-request globals. The only extraction-script change is obtaining an identically configured engine from the process-local cache. They still produce the same files and stream the same `FIELD_RESULT` and model-crop events into the existing coordinator.

The following are unchanged:

- RapidOCR and Tesseract page readings and their concurrent execution.
- Original and cleaned crop variants, OCR settings and image resolutions.
- Tesseract close-up reads and its existing retry conditions.
- AI reader selection, request count, scheduling and verification requirements.
- Field normalization, disagreement handling, withheld values and review flags.
- Checkbox checks, arithmetic/format validation, saved-review policy and exports.
- PDF rendering, processing timeouts, status polling and the frontend.

No direct-PDF extraction bypass was restored.

## Lifecycle and isolation

The private worker protocol uses stdin/stdout, with request IDs to prevent mixing responses. Processes execute one request at a time; the pool bounds concurrency. Per-request output limits and deadlines remain enforced. Queued cancellation does not interrupt a different active request.

A timeout, cancellation, crash or invalid response terminates the affected worker before replacement. A failed stage remains a failed stage; it is not treated as a verified reading. Coordinator error/shutdown cleanup releases the pools. Windows cleanup terminates the venv launcher and its child process. A Python input-reader thread exits the process if its parent closes the pipe, including while OCR is active.

Native libraries are imported before starting that input-reader thread to avoid a Windows NumPy/CRT initialization stall. There is a real-model startup regression test for cold and warm requests. Per-job script globals and temporary arrays are released after execution; only models and imported libraries are intentionally retained. Detailed profiling wrappers are reset between requests rather than accumulating.

## Benchmark method

The baseline and persistent modes use separate disposable PostgreSQL databases, the real Django API, the real OCR coordinator, Chrome and the existing frontend build. Both modes process the same synthetic digital claim A followed by scanned claim B. Uploads force fresh processing and do not reuse saved reviews. Persistence is cold on A and warm on B. No real user account or document was modified.

Both modes use local RapidOCR, Tesseract and OvisOCR3. These are Windows development-machine measurements, not AWS/Gemini timings. They are single paired runs, with ordinary machine-load and polling variation, not a statistical performance guarantee.

| Document | Baseline upload-to-result | Persistent upload-to-result | Baseline worker time | Persistent worker time |
| --- | ---: | ---: | ---: | ---: |
| Digital A, cold models | 166.765 s | 163.639 s | 163.499 s | 162.573 s |
| Scanned B, reused models | 170.883 s | 177.114 s | 167.705 s | 173.741 s |

Upload-to-result includes a three-second status-polling interval. Worker time excludes final persistence and retrieval. Small wall-time differences should not be attributed entirely to model reuse.

The warm run reused both models: page initialization fell from **950.811 ms to 0.019 ms**, and crop initialization fell from **930.066 ms to 0.026 ms**. A separate real-model regression test also confirms cold versus reused engine state. Future profiles expose `rapidPageReuseCalls` and `rapidCropReuseCalls` counters.

Warm page-OCR wall time was 39.150 s before and 27.013 s after. However, field-verification wall time rose from 121.453 s to 139.789 s. Ovis inference accounted for most of that increase: 118.570 s before versus 138.800 s after, with the same 33 requests and no timeouts. This measurement identifies where the extra time occurred; it does not establish why the AI requests were slower.

**There is no consistent end-to-end speed improvement demonstrated by this trial.** Model startup overhead is eliminated on reuse, but the long AI-verification stage remains dominant. The cold document's small difference is also within ordinary run/polling variation. Do not treat persistence alone as the fix for the reported 21-minute AWS processing time. Repeated representative AWS measurements are needed before enabling it there.

## Verification parity

The comparison checks complete page results, including raw/normalized values, confidence scores, every engine reading and attempt, bounding boxes, service rows, checkbox evidence, warnings and review outcomes. Only elapsed-time measurements, generated request/document IDs and the verification timestamp are excluded.

Both documents matched exactly: **89 total fields and 67 three-engine comparisons**, including the original engine attempts and confidence scores. Document-level validation issues, withheld values and review outcomes also matched.

| Evidence count | Digital A: both modes | Scanned B: both modes |
| --- | ---: | ---: |
| RapidOCR page calls | 1 | 1 |
| RapidOCR crop-variant calls | 68 | 66 |
| Tesseract page calls | 1 | 1 |
| Tesseract primary crop calls | 34 | 33 |
| Tesseract retry calls | 29 | 33 |
| Ovis requests / successful readings | 34 / 34 | 33 / 33 |
| Ovis timeouts / unavailable readings | 0 / 0 | 0 / 0 |

The browser also opens the completed reader and checks authenticated Excel export. The test keeps all disagreements and withheld values; persistence is not an accuracy-policy change.

## Memory tradeoff

A local snapshot during AI verification showed about 220 MB combined working set for one retained page worker, one crop worker and their two Windows launchers. This excludes the coordinator, Tesseract, database, AI model and other application processes. It is not a peak-memory measurement or an AWS sizing estimate. Additional active slots or a second crop process retain more memory.

The baseline releases Python processes after their stage; persistent mode intentionally keeps model memory resident. Benchmark memory as well as latency before deployment.

## Local activation and rollback

The feature is off by default. The benchmark explicitly enables it in its isolated worker. The normal local preview has not been restarted or reconfigured.

To enable it in the usual local portal, add this to the existing backend `.env` and restart its OCR coordinator using the usual launcher:

```dotenv
OCR_PERSISTENT_WORKERS=1
```

Remove the setting or use `0`, then restart to return to per-stage Python subprocesses. No database migration or frontend rebuild is required. Use a new copy when testing an already uploaded PDF so duplicate detection or saved results do not distort the measurement.

## Evidence and tests

Final checks passed: **107 Node tests, 13 Python tests, ESLint, TypeScript, the backend build and Git whitespace checks**. The frontend working tree is unchanged. Backend HEAD remains `1b07f73`. The disposable benchmark processes were stopped, with no persistent OCR worker left running.

- Existing Node regression suite plus worker-pool streaming, capacity, cancellation, timeout, crash, output-limit and recovery tests.
- Real Python daemon isolation/cancellation and real RapidOCR cold/warm startup tests.
- Python cache-key and repeated-profiling tests.
- ESLint, TypeScript checks and backend packaging.
- Full results, profiles and comparison JSON: `tmp/persistent-ocr-benchmark/`.
- Local benchmark harness: `../PDF_TO_HDM_Frontend/tmp/persistent-ocr-benchmark.mjs`.
- Strict result comparison: `tmp/compare-persistent-ocr.mjs`.

The temporary benchmark utilities are ignored local artifacts. The source changes and this report remain uncommitted. Unrelated AWS documentation was left intact.
