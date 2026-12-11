# Local parallel three-reader trial

Status: implemented and locally validated; disabled by default. This is not a production rollout or an AWS performance certification.

## Scope and architecture

The dependency investigation is in [PARALLEL_THREE_READER_DESIGN.md](PARALLEL_THREE_READER_DESIGN.md).

The default pipeline still renders with PDFium, runs RapidOCR and Tesseract page reads concurrently, maps fields, generates crops, collects the third reading, compares, checks checkboxes, validates and saves. The pre-existing external-API streaming flag remains available independently.

The new opt-in coordinator is `ocr/reader-coordinator.mjs`, integrated in `ocr/ocr-worker.mjs`. It uses dependency-aware execution (Option B). Existing form alignment relies on OCR anchors; PDFium alone does not supply trustworthy field locations. Consequently, the AI reader cannot safely start immediately after rendering. Each page becomes eligible after its required page readings are available. AI requests start on individual `OVIS_CROP` events, without waiting for unrelated pages or all close-up OCR.

The new `TESSERACT_CROP` event makes the exact same cleaned crop available before RapidOCR finishes its two close-up variants. Tesseract retains its page-before-crop order and crop ordering so segmentation parameters and recognizer state do not race. Local Ovis uses the existing sidecar and inference cap; external providers use existing encrypted user preferences and protocol adapters. No additional model process is created.

All required reader tasks settle before the existing `applyVerification` function runs. The existing `applyCheckboxes`, `verifyDocument`, audit and transaction code remain in the downstream path. Neither `accuracy.mjs` nor `auto-verify.mjs` has been rewritten or replaced. Missing readings remain unavailable, never successful blanks or votes.

## Local configuration

Disabled by default (also accepts `false`):

```dotenv
OCR_PARALLEL_THREE_READER_ENABLED=0
```

Example isolated trial configuration for the observed Gemini quota:

```dotenv
OCR_PARALLEL_THREE_READER_ENABLED=1
OCR_PERSISTENT_WORKERS=1
OCR_API_CONCURRENCY=2
OCR_API_MIN_INTERVAL_MS=4500
OCR_GEMINI_CONCURRENCY=2
OCR_JOB_CONCURRENCY=1
```

`OCR_OPENAI_CONCURRENCY` and `OCR_CLAUDE_CONCURRENCY` optionally refine the shared API cap. They do not bypass pacing. There is no automatic quota discovery: configure pacing for the actual account/model quota. The process-wide scheduler covers document requests in this worker; it cannot account for other applications or provider connection checks. The existing advisory lock still permits only one worker per database.

A document's mode is pinned in its existing JSON result at claim time and retained through recovery/manual retry. Turning the flag off affects newly claimed documents; it does not change an already pinned document halfway through processing. No schema migration, API-key configuration system, frontend settings page or deployment change is required.

## Failure handling and recovery

Reader failures are independent where their inputs exist. A failed RapidOCR page may prevent safe field mapping; that page is not given guessed coordinates, and the document cannot be reported successfully complete. Available field evidence from other pages is retained. A failed Tesseract worker is discarded; its missing readings remain unavailable while RapidOCR/AI continue.

New-mode Tesseract operations have deadlines based on the existing page-OCR budget, including stalled-worker termination. Python and API deadlines remain in force. Existing Tesseract retries and provider error semantics are retained. The current API adapter returns 429/503/unreadable/timeout evidence rather than blindly retrying HTTP errors; this change does not add a retry storm or silently accept two-reader agreement.

Successful AI readings are checkpointed transactionally into the existing document JSON, with owner/status/version guards. The key hashes exact crop bytes, page, field index/label, endpoint, model and prompt identity. Only successful matching readings can be reused. Checkpoints are excluded from public document responses and removed from the final completed result. A crash between receiving an API response and saving its checkpoint can still cause a repeated call. Changing model weights behind an unchanged model alias is not detectable by this identity.

Final document completion still requires comparison, checkbox processing, automatic verification and the existing result/assets/audit transaction. A failed final save leaves the new-mode job processing and eligible for durable recovery; in-memory completion is not exposed as a committed result.

## Diagnostics and frontend compatibility

Additive `pipelineMode` and `readerDiagnostics` data expose phases, reader lifecycle times, successful/failed field counts, timeout/error classifications, logical model calls, reused readings and Tesseract retries. They contain no keys or raw document images. A lifecycle duration includes waiting between that reader's operations; it is not CPU time. Profiling retains actual API timing separately.

Existing frontend progress, polling, review and export contracts are preserved. No new engine-status panel was added. A reader's 100% is still not document completion; phase and final document status are the authoritative distinction. Saved human review reuse is marked explicitly instead of claiming fresh readers ran.

## Files

- `.env.example`: default-off flag and optional provider caps.
- `ocr/reader-coordinator.mjs`: lifecycle, independent failures, deadlines, mapping guards, bounded field registry, mode selection and checkpoint identity.
- `ocr/ocr-worker.mjs`: dependency-aware scheduling, early crop consumption, reader result collection, checkpoint reuse and safe save-failure handling.
- `ocr/verify_regions.py`: early Tesseract crop event in opt-in mode; legacy event order remains unchanged.
- `ocr/reader-preferences.mjs`: selected provider uses its configured cap under the shared limiter.
- `ocr/ovis-ocr.mjs`: non-secret reader configuration identity for checkpoint matching.
- `ocr/document-store.mjs`: atomic mode pinning, guarded checkpoints, private projections and final checkpoint removal.
- `backend/documents.py`: hide internal checkpoints and preserve mode/checkpoints through retry.
- `test/reader-coordinator.test.mjs`: concurrency barriers, timeout cleanup, mapping bounds, provider caps, verification parity and missing-reader tests.
- `test/reader-preferences.test.mjs`: all three provider selections retain the coordinator cap and validated values.
- `test/reader-checkpoint.test.mjs`: claim/checkpoint guards and transaction failure behavior.
- `test/test_ovis_crop_stream.py`: legacy/new event ordering and byte-identical crops.
- `backend/tests.py`: checkpoint privacy and retry preservation.
- `docs/PARALLEL_THREE_READER_DESIGN.md`: pre-implementation dependency map.
- This report: results, limitations and local-only handover.

## Test and benchmark results

Performance comparison, crash recovery and extended browser checks completed successfully. Do not infer live-provider or AWS speed from controlled replay timings.

### Controlled replay: all three modes

The two-page `mixed.pdf` combines reference digital claim A and scanned claim B: 89 total fields, including 67 model-read text fields and 22 checkbox fields. Real PDFium, RapidOCR, Tesseract, PostgreSQL, Django and browser upload/export ran in disposable local environments. Gemini transport was replaced **only in the test process** with exact crop-hash/label-matched recorded responses and fixed 1-second response latency. Starts were spaced 4,500 ms apart in every timing mode. No live external API calls were made in this trial.

The recorded set intentionally contains 22 successful AI readings and 45 historical HTTP 429 outcomes. Those are injected historical responses, **not 45 new rate-limit violations**. This measures scheduling and failure/verification parity, not current Gemini reliability or accuracy with a healthy API account.

| Metric | Legacy | Prior API streaming | New coordinator |
|---|---:|---:|---:|
| Processing before final commit | 377.653 s | 348.103 s | 349.083 s |
| Processing through commit | 377.822 s | 348.365 s | 349.289 s |
| PDF rendering/preparation | 11.844 s | 11.551 s | 12.010 s |
| Page OCR wall time | 64.320 s | 66.358 s | 67.627 s |
| First AI request after processing began | 78.660 s | 49.110 s | 50.099 s |
| AI wait after local field OCR | 276.315 s | 256.149 s | 256.896 s |
| AI response durations summed | 67.727 s | 67.587 s | 67.664 s |
| AI first-to-last response span (includes pacing) | 298.021 s | 298.012 s | 298.020 s |
| AI field requests | 67 | 67 | 67 |
| RapidOCR crop passes | 134 | 134 | 134 |
| Tesseract initial crop calls | 67 | 67 | 67 |
| Tesseract crop retries | 62 | 62 | 62 |
| Recorded HTTP 429 outcomes | 45 | 45 | 45 |
| AI timeouts | 0 | 0 | 0 |
| Comparison | 8.613 ms | 9.000 ms | 9.011 ms |
| Automatic validation | 2.803 ms | 2.555 ms | 2.532 ms |
| Ground truth correct / withheld / incorrect | 20 / 44 / 0 | 20 / 44 / 0 | 20 / 44 / 0 |
| Text fields needing review | 47 | 47 | 47 |
| Sampled peak summed working set | 1,851 MiB | 2,082 MiB | 2,163 MiB |
| Observed process-tree CPU time | 378.25 s | 374.38 s | 378.55 s |

All 89 normalized full-field records match across all three modes after excluding elapsed times, request IDs, document IDs, check timestamps and equivalent raw JSON formatting. All local OCR evidence and final decisions match. The measured reduction is 28.570 seconds (7.6%) versus legacy. This is one controlled local run per mode, not an AWS performance guarantee. The new mode was 0.980 seconds slower than prior API streaming in this single run. **No additional speed improvement over the existing streaming mode is demonstrated.** The new coordinator primarily adds independent failure handling, explicit lifecycle diagnostics and recovery checkpoints. Earlier Tesseract crop work did not reduce the quota-dominated critical path further.

The 64 ground-truth checks cover known nonblank reference values. They are not all 89 fields, so the accuracy counts and NEED REVIEW counts have different denominators. Stage times overlap in parallel mode and must not be summed as if sequential.

### Resource measurement method

A local Windows sampler reads process CPU counters and working sets once per second for the isolated Node OCR worker and its descendants (including Python OCR/render helpers). It excludes Django, PostgreSQL, Chrome, the normal preview and the existing model sidecar. These API-mode trials do not measure GGUF inference resources. Summed working sets can count shared memory more than once; they are not host RAM usage or private committed memory. Short-lived processes between samples can be missed. Values are sampled observations, not precise CPU billing or absolute memory maxima.

The new-mode sampler was attached shortly after its worker started; the major rendering/OCR phases were captured. No worker replicas, OCR thread settings, page images, PDF inputs or production resources were increased. A two-vCPU AWS instance may experience different CPU contention and throughput; this local benchmark cannot establish its production timings.

### Remaining limits

- OCR anchors remain a hard dependency for safe field mapping. No native-PDF shortcut or guessed form coordinates were introduced.
- Tesseract retains one worker and its existing page-before-crop order. This prevents parameter races but limits how early its crop work can begin.
- API pacing still dominates the measured tail. Concurrency does not raise a provider quota.
- The reference timing set contains two synthetic claims (one digital, one scanned); it is not a broad validation of all arbitrary PDFs or hospital layouts.
- Live OpenAI, Claude and Gemini availability, billing and model permissions are not proven by replay/unit tests. Native transport, encrypted preference selection and response validation are covered by controlled tests for all three.
- No local GGUF throughput improvement is claimed. The existing sidecar, prompts, model settings and concurrency limit are retained.
- Internal checkpointing reduces repeat successful AI calls on recovery, but cannot guarantee exactly-once external calls across the response-to-checkpoint crash window.

RapidOCR summed page-plus-crop inference durations were 99.561 / 97.597 / 97.959 seconds (legacy / prior streaming / new). Corresponding Tesseract summed page, crop and retry durations were 36.035 / 34.356 / 31.708 seconds. These are call-duration sums under concurrent execution, not CPU times or independent end-to-end reader spans. In the new coordinator, lifecycle spans were RapidOCR 79.222 s, Tesseract 79.144 s and AI 298.031 s; baseline modes did not expose equivalent lifecycle diagnostics.

No timing data from the crash-recovery test or browser workflow is mixed into the performance comparison. Those tests use fast controlled responses and are functional checks only. No threefold speedup, local GGUF speedup or production throughput improvement is claimed.

### Actual worker interruption and recovery

An isolated worker was forcibly terminated, including its OCR subprocess tree, after three successful AI readings were durably checkpointed. A replacement worker started against that disposable database with `OCR_PARALLEL_THREE_READER_ENABLED=0`.

Passed assertions:

- The incomplete row remained processing, not complete.
- Its pinned mode remained `parallel-three-reader`.
- All three checkpointed successful readings were reused without new calls for those readings.
- Final result completed through the normal persistence flow.
- Internal checkpoint data was absent from the public result.
- All 89 normalized full-field records still matched the legacy result.
- The final PDF view and Excel export succeeded.

This was a real isolated worker/process-tree interruption and database recovery, not only a mocked coordinator test. The normal preview worker was never interrupted. Replay latency was shortened and pacing removed **only for this functional test**, so its elapsed time is not a performance comparison.

## Final validation results

| Check | Result |
|---|---|
| Backend JavaScript suite (`npm test`) | 137 passed, 0 failed/skipped |
| Django (`manage.py test backend.tests`) | 22 passed |
| Python (`unittest discover -s test -p 'test_*.py'`) | 14 passed |
| Frontend JavaScript suite (`npm test`) | 10 passed |
| Backend lint / typecheck / build | Passed |
| Frontend lint / typecheck / build | Passed |
| Controlled PDF benchmark | All 3 modes completed; 89/89 full-field parity |
| Service lines / warnings / verification / source audit | Identical across all 3 modes after excluding volatile metadata |
| Forced worker interruption / recovery | Passed; 3 successful readings reused; 89/89 field parity |
| Extended browser integration | Passed; details below |

The browser test retained all assertions from the existing `test/split-integration.mjs` and added manual correction/save checks in an ignored local copy. It used two disposable accounts and synthetic digital, scanned and blank claim PDFs. Results: login passed; invalid upload rejected with HTTP 400; one single upload and two batch uploads completed; 70 text fields checked for the three-reader/missing-evidence contract; preview and original-PDF downloads passed; Excel download passed; manual correction persisted; the new pipeline mode survived that correction; internal checkpoints were absent from public responses; another account could not access the documents or originals; no browser page errors were reported.

For this browser test, the local Ovis **protocol** used controlled recorded responses or explicit unavailable outcomes. It did not run a second model instance or measure live GGUF inference. The API benchmark likewise used controlled Gemini transport. Therefore these results prove application integration and deterministic parity, not live provider service availability.

### Failure and concurrency coverage

- Synchronization barriers prove independent reader starts, waiting for all required outcomes, and no premature comparison.
- Existing streaming tests prove individual crops can start model work before a later page is ready, bound producer concurrency and preserve Tesseract order.
- Python event-order tests prove `OVIS_CROP` and the new `TESSERACT_CROP` precede RapidOCR close-up completion; all generated crop PNG bytes match the legacy path.
- Coordinator tests inject reader exceptions, partial results, cancellation and a stalled reader deadline with cleanup. Missing RapidOCR, Tesseract or AI cannot become agreement even when the other two match.
- Existing provider/reader tests cover 429, 503, unavailable endpoints, timeout/lane release, malformed responses, invalid/duplicate field mapping, missing crops, cancellation and queue limits. New tests cover coordinator caps through encrypted preferences for OpenAI, Claude and Gemini.
- Python-pool tests cover malformed worker output, process failure, active/queued cancellation, shutdown and process recovery. They are component tests; not every failure was injected into a real full PDF run.
- Checkpoint tests inject rejected writes and final commit failure, verify rollback/version behavior and prevent uncommitted evidence reuse. Actual PostgreSQL recovery was tested separately with a killed worker.
- The API path has no blind HTTP-error retry loop to exhaust. Existing Tesseract retries remain intact (62 retries in each matched benchmark); unavailable outcomes remain reviewable after attempts finish.

`successfulFields` means a reader returned a reading, not that verification accepted the value. The existing comparison and validation rules decide acceptance independently.

## Local artifacts and reproducibility

Local QA harnesses and output are under the ignored `tmp` directories; none are committed or packaged as production code:

- Backend `tmp/three-reader-replay.mjs`, `tmp/replay-provider.mjs`: disposable-database/browser benchmark with fixed recorded Gemini responses.
- `tmp/sample-resources.py`: one-second Windows worker-tree CPU/working-set sampling.
- `tmp/compare-three-readers.mjs`: reference accuracy and full-field parity comparison.
- `tmp/three-reader-recovery.mjs`: forced isolated worker interruption and checkpoint reuse validation.
- `tmp/three-reader-ui.mjs`, `tmp/replay-local.mjs`: isolated browser suite with controlled Ovis-compatible responses.
- Frontend `tmp/three-reader-integration.mjs`: original split-integration assertions plus manual review/save checks.
- Backend `tmp/three-reader-replay/comparison.json` and `resource-summary.json`: machine-readable timing, reference scoring and resource results.
- Backend `tmp/three-reader-replay/`: per-mode result JSON and worker profiles.
- Backend `tmp/three-reader-recovery/`, `tmp/three-reader-ui.log`, `tmp/three-reader-final-tests.log`: recovery, browser and final regression evidence.

The replay requires the already-local synthetic crop recordings under `tmp/parallel-api-benchmark`. It does not require or read a real user API key. These ignored harnesses are local evidence rather than a portable new CI dependency. The tracked unit tests do not depend on those recordings.

## Git, service and deployment state at validation completion

The following records the original local-only validation state, before the subsequent user-authorized GitHub publication. Publishing this implementation does not enable the feature or change a deployed environment.

- Backend remains at `f342ba9`; source/tests/docs changes remain uncommitted in the working tree.
- Frontend remains at `bfd3a1a`; tracked frontend files remain clean. Only ignored local QA files/build output were generated there.
- No commits, GitHub pushes, deployments, AWS changes, production/staging environment edits or dependency additions were made.
- No normal-preview service was restarted. Original local worker PID 23580 was verified still running with its original creation time.
- Isolated QA services were started and stopped, and one disposable worker was deliberately restarted for recovery testing. Their disposable databases/directories were cleaned up.
- Pre-existing untracked AWS documents were left untouched.
- The new flag remains absent/off in the normal preview and deployed configuration. The only enabled settings were passed to isolated test processes.

To test a fresh legacy document after disabling the flag, upload a new copy. Existing pinned documents intentionally retain their selected mode through recovery.

## Conclusion

The local implementation preserves measured extraction/verification results and adds independent reader lifecycle handling and durable successful-AI checkpoints. It starts the third reader at the earliest trustworthy crop boundary, not before OCR-dependent field mapping. It was about 7.6% faster than legacy in the controlled trial, but did **not** beat the already-existing API-streaming mode. Keep it opt-in; do not treat the extra coordination as evidence of a further production speedup without a representative AWS/live-provider benchmark.
