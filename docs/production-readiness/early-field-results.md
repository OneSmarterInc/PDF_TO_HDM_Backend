# Early field results and AWS rollout

## Continuous populated-field queue (latest local change)

The early queue is no longer limited to name, DOB and address. PDF word positions locate populated fields on anchored digital professional claims; for scans, the first successful page reader supplies headings and word boxes. Every field discovered by that source is queued immediately in sequence. Known mapped fields on subsequent pages also run before the final full-page coverage join. Unknown layouts still need successful location, and coverage may discover additional fields or trigger disputed-field rechecks. Empty template cells are not automatically turned into extracted fields.

Progress now distinguishes Fields found, completed field checks, agreement and final page coverage. `fieldsFound`, `fieldsChecked` and `fieldsAgreed` are explicit progress API counters; the old `verified` property remains for compatibility and does not mean agreement.

Same synthetic one-page PDF regression, real OCR with recorded Gemini responses: first completed check visible at 13.1 seconds; City, State, ZIP, Insured ID and Insured name visible by 24.9 seconds while page OCR was still running. Full run: 108.8 seconds. Final output: 45 fields, 4 Needs review, all values unchanged; 29 correct, 3 withheld, 0 incorrect and 0 missing across 32 reference checks. These are completed-check timings, not live API agreed-value timings. Recorded responses intentionally reject newly shaped crops; the full-layout fallback is part of this accuracy test.

Validation: 158 backend Node tests, 12 frontend unit tests, continuous-field browser regression through City/State, lint and builds. Existing acceptance-control tests also remain available. No new environment variable is needed: use `OCR_FIELD_SEQUENCE=1`. These latest changes require backend and frontend deployment before they affect AWS.

The field-sequence pipeline now locates Patient name, Date of birth and Address before joining both full-page OCR readers. Digital professional claims use the PDF's printed heading coordinates; scanned claims try the first successful page reader's heading alignment. Unknown or unaligned layouts use the existing mapping path. Coordinates alone never count as extracted values or reader agreement.

A dedicated Tesseract crop worker runs alongside page Tesseract. Each early crop goes to RapidOCR, Tesseract and the configured API reader. Results publish after all three settle. Up to two fields can now be in flight, with publication strictly ordered. Full-page OCR continues to check coverage. Disputed early fields are checked again using the full-page mapping, retaining the earlier comparison for audit. Reader vote requirements, final validation, checkbox processing and export restrictions remain in place.

## Total-time optimization

Local comparison on 11 December 2026, same synthetic `legacy-A-digital.pdf`, real OCR and recorded Gemini responses:

| Measurement | Serial continuous fields | Bounded two-field window |
| --- | ---: | ---: |
| Browser-observed completion | 108.8 s | 94.6 s |
| Worker processing | 107.9 s | 92.5 s |
| First completed check visible | 13.1 s | 16.5 s |
| First agreed nonempty value (worker) | 62.8 s | 63.0 s |
| Final fields / Needs review | 45 / 4 | 45 / 4 |
| Reference correct / withheld / incorrect / missing | 29 / 3 / 0 / 0 | 29 / 3 / 0 / 0 |

Completion improved by 14.2 seconds (13%) in these single local runs; first-field latency did not improve. All 45 final values match exactly. Profile events verify 66 completed comparisons/rechecks published in start order after all three readers settled, with at most two unpublished fields and two API requests in flight. Recorded responses reject changed early crops, so early completed checks are not evidence of early agreed values. Replay disables provider pacing for deterministic comparison; production keeps its existing rate limit. These are not live Gemini or AWS timings, nor an accuracy guarantee for other PDFs.

The scheduler overlaps API latency with the next field's local OCR. OpenCV defaults to one thread per process. Byte-identical RapidOCR image variants reuse inference while preserving both variant entries; distinct pixels still require separate inference. Comparison rules, image resolution, readers, retries and final coverage checks remain unchanged. The CPU/reuse change alone did not yield a measurable improvement in this fixture.

Validation: 160 backend Node tests, six targeted Python tests, backend lint/build and continuous-field browser regression passed. No new environment setting is required; keep `OCR_FIELD_SEQUENCE=1`. The local changes need deployment before they affect AWS.

Progress explicitly distinguishes Locating fields, Verifying fields and Final checks. Page OCR percentages are no longer presented as overall completion. The results banner displays completed check counts. A completed check can still require review; it does not mean an agreed value exists.

## Validation on 2026-12-11

Same synthetic `test/fixtures/legacy-A-digital.pdf`, real OCR, recorded Gemini crop responses:

| Measurement | Previous field sequence | Early field sequence |
| --- | ---: | ---: |
| First completed field check visible | 56.8 s | 16.4 s |
| Full processing observed by browser | 101.5 s | 102.3 s |
| Final field count | 45 | 45 |
| Needs review | 4 | 4 |
| Reference checks correct / withheld / incorrect / missing | 29 / 3 / 0 / 0 | 29 / 3 / 0 / 0 |

All final field values matched the prior baseline. Recorded responses reject changed early crop images, so this run intentionally exercises unavailable early responses and full-layout rechecks. **The first-check timing is not evidence of a usable agreed value within 30 seconds.** The live Gemini trial started the first crop around 10 seconds and published its comparison around 16 seconds, then encountered HTTP 429 quota exhaustion; no clean live accuracy or latency claim is made. The replacement API key was not yet saved at the time of this report.

Backend: 157 Node tests; five targeted Python tests. Frontend: 12 unit tests and browser regression covering name → DOB → address, pending-value hiding, and editing/export restrictions. Lint and builds passed in both repositories. Additional final timing metrics distinguish `timings.firstFieldCheckMs` from `timings.firstVerifiedValueMs` (absent if no agreed nonempty value).

## Environment and deployment

The existing `OCR_FIELD_SEQUENCE=1` flag enables this behavior; no additional feature flag is needed. The local backend already has it set. The AWS template now sets:

```dotenv
OCR_FIELD_SEQUENCE=1
OCR_PERSISTENT_WORKERS=1
OCR_FIELD_PROCESSES=1
OCR_LIMIT_OPENCV_THREADS=1
```

Keep `OCR_JOB_CONCURRENCY=1` and `OCR_NEURAL_THREADS=2` initially. Keep Gemini pacing enabled (default `OCR_GEMINI_MIN_INTERVAL_MS=4500`); disabling it does not increase account quota. Field sequence overrides page-first mode, so no `OCR_PAGE_FIRST` change is required. It requires a configured external API reader.

The CloudFormation default is now `TaskCpu=4096`, `TaskMemory=8192` (4 vCPU / 8 GiB), allowing page OCR and crop OCR to overlap with less CPU contention. This is a supported [Fargate CPU/memory combination](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/task-cpu-memory-error.html), not a measured production sizing guarantee. Existing stacks retaining previous parameter values need an explicit TaskCpu update; increased CPU increases infrastructure cost.

Build and deploy the new backend image and frontend bundle, update the ECS task definition/environment, and roll the ECS service. A GitHub push alone is not confirmation of deployment. No AWS deployment or AWS measurement was performed in this task. Test a fresh upload after rollout; existing documents pinned to the legacy pipeline retain their recovery behavior.

Use CloudWatch profiling (`OCR_PROFILE=1`) to verify early crop events occur before page OCR completion and measure first agreed value latency. Check CPU/memory utilization and provider 429s alongside timings. PDFs with unsupported layouts or many pages still need more location/rendering work, so a universal 30-second response or full completion guarantee is not justified. Do not scale multiple OCR tasks against the current single-worker database lease without redesigning that coordination.

For live validation, save the replacement key through the portal's OCR settings, test the connection, and rerun the same PDF. Gemini limits are [per project, not per API key](https://ai.google.dev/gemini-api/docs/rate-limits); rotating a key in the same project may retain the quota restriction. Keep keys in the existing encrypted settings/secret mechanism, never source control.
