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

Keep `OCR_JOB_CONCURRENCY=1` and `OCR_NEURAL_THREADS=2` initially. Keep Gemini pacing enabled (default `OCR_GEMINI_MIN_INTERVAL_MS=4500`); disabling it does not increase account quota. Use `OCR_PAGE_FIRST=1` with `OCR_FIELD_SEQUENCE=1` for shared page API reads and progressive completed fields. An explicit `OCR_PAGE_FIRST=0` retains crop-only API reading. It requires a configured external API reader.

The CloudFormation default is now `TaskCpu=4096`, `TaskMemory=8192` (4 vCPU / 8 GiB), allowing page OCR and crop OCR to overlap with less CPU contention. This is a supported [Fargate CPU/memory combination](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/task-cpu-memory-error.html), not a measured production sizing guarantee. Existing stacks retaining previous parameter values need an explicit TaskCpu update; increased CPU increases infrastructure cost.

Build and deploy the new backend image and frontend bundle, update the ECS task definition/environment, and roll the ECS service. A GitHub push alone is not confirmation of deployment. No AWS deployment or AWS measurement was performed in this task. Test a fresh upload after rollout; existing documents pinned to the legacy pipeline retain their recovery behavior.

Use CloudWatch profiling (`OCR_PROFILE=1`) to verify early crop events occur before page OCR completion and measure first agreed value latency. Check CPU/memory utilization and provider 429s alongside timings. PDFs with unsupported layouts or many pages still need more location/rendering work, so a universal 30-second response or full completion guarantee is not justified. Do not scale multiple OCR tasks against the current single-worker database lease without redesigning that coordination.

For live validation, save the replacement key through the portal's OCR settings, test the connection, and rerun the same PDF. Gemini limits are [per project, not per API key](https://ai.google.dev/gemini-api/docs/rate-limits); rotating a key in the same project may retain the quota restriction. Keep keys in the existing encrypted settings/secret mechanism, never source control.


## Completed fields remain editable during processing

The two-field background window remains enabled. In field-sequence mode the reader displays only fields with `fieldReady=true`; pending fields keep stable internal indexes but do not render waiting cards. An early disagreement remains hidden until its full-layout reread is complete. Agreed early fields are displayed immediately after the three-reader comparison. The banner reports completed fields and background work separately. Whole-document export remains locked until completion and pending edits are saved.

The correction endpoint now accepts edits and reader acceptance for ready fields while a field-sequence job is processing. It requires the current document version, checks ownership, locks the database row, and rejects unfinished fields. Saved decisions are retained in an internal `fieldCorrections` map in the existing result JSON, keyed by stable page/field index and validated group/label identity. Live polling overlays those decisions. Final worker persistence locks and reads the latest database version, merges decisions, synchronizes service-line values, and reruns document validation before committing. A stale browser cannot overwrite a newer correction. Checkpoint updates retain owner/status guards and update only their JSON subtree; they no longer fail merely because a user edit advanced the version.

No schema migration or new environment setting is needed. Keep `OCR_FIELD_SEQUENCE=1`. Backend and frontend must both be deployed; older workers do not publish the new readiness marker. This change improves when users can work, not provider latency or quota. Final cross-field checks can still add document-level warnings, but do not replace user corrections.


Validation of completed-field editing: 163 Node tests and 29 Django contract tests, frontend unit tests, lint/builds, and two browser regressions cover editing and reader acceptance during processing. The same synthetic one-page PDF completed in 95.6 seconds (previous bounded-window run: 94.6 seconds), retaining all 45 values, four Needs review flags, and 29 correct / 3 withheld / 0 incorrect / 0 missing reference checks. A correction saved during processing survived live polling, subsequent checkpoints, final persistence and export. In this recorded-response run the first finalized field appeared at 67.6 seconds: early crop hashes lack recorded responses and require full-layout rereads. The previous 16.5-second measurement was an incomplete early check, not a finalized field. These results do not establish live Gemini/AWS latency or a total-time improvement.


## Faster straight-page rendering

The renderer now uses a conservative reduced-size orientation check before the existing full-resolution deskew. It requires at least 12 long rules across three page bands, a 95th-percentile absolute angle no greater than 0.1 degrees, and no candidate above 0.3 degrees. This is only a decision to leave an already straight image untouched: OCR resolution, PNG encoding, and the image sent to each reader remain unchanged. Tilted, sparse or ambiguous pages use the original algorithm. The preliminary check adds a small cost to that fallback.

Paired local render-only measurements on 11 December 2026:

| Fixture | Previous | Updated | Path |
| --- | ---: | ---: | --- |
| Same PDF, legacy-A-digital | 6.72 s | 2.26 s | Straight |
| legacy-B-digital | 6.57 s | 2.26 s | Straight |
| legacy-B-scan | 6.89 s | 2.17 s | Straight |
| legacy-B-skew | 7.06 s | 7.40 s | Full-resolution fallback |
| legacy-blank | 6.54 s | 2.20 s | Straight |

All five fixture outputs are pixel-identical to the previous renderer, with identical page sizes, rotation values, embedded text and field-location metadata (excluding the new diagnostic method label). Regression tests compare image pixels and angles at 12 rotations, including either side of the 0.35-degree threshold; sparse/header-only evidence must fall back. These checks establish equivalence for the tested inputs, not every possible PDF. No extraction thresholds or reader votes changed.

The worker now records `timings.pdfRenderMs` separately from `timings.previewPublishMs` and switches its message to "Saving page previews" during database preview writes. With existing `OCR_PROFILE=1`, logs also record `skewFastPathCalls`, `skewFullResolutionCalls`, `pdfRasterMs`, `skewMs`, and `previewPublishMs`. No new environment variable or dependency is required. AWS's reported 80-second stage has not been profiled here; the local 66% render reduction must not be represented as a measured AWS speedup. Deploy the backend and measure a fresh upload before drawing that conclusion.


## One Gemini page read with incremental field comparisons

The field-sequence path now supports `OCR_PAGE_FIRST=1`. Gemini receives the rendered page once with stable field IDs, group/label names and normalized boxes, never either OCR engine's extracted answers. Each field still receives its existing RapidOCR and Tesseract crop reads and retries. A page API value is accepted only after the unchanged three-reader comparison agrees on a nonempty value. Disputed, unreadable, missing, blank or newly discovered fields receive an individual API crop read. An unavailable page provider does not fan out into crop retries. Invalid or oversized page mappings retain the existing crop path. The bounded two-field window, ordered comparison publication, completed-field editing, checkpoints for individual crop calls, and provider pacing remain intact.

Live same-PDF comparison on 11 December 2026 using the newly saved Gemini project:

| Measurement | Individual Gemini crops | Shared page plus disputed crops |
| --- | ---: | ---: |
| Actual Gemini HTTP requests | 39 | 8 (1 page + 7 crops) |
| Browser-observed full completion | 201.4 s | 91.8 s |
| First completed fields observed | 16.7 s | 19.6 s |
| Final fields / Needs review | 45 / 3 | 45 / 3 |
| Reference correct / withheld / incorrect / missing | 30 / 2 / 0 / 0 | 30 / 2 / 0 / 0 |
| Recorded API errors | 0 | 0 |

All 45 final values matched after restoring the deliberate UI test edit. This is approximately 79% fewer requests and 54% less total time in these local single runs; first-field latency increased by about three seconds. It is not an AWS performance guarantee or an accuracy claim for untested documents. Browser upload, processing-screen gating, editing while OCR continues, edit persistence, final restoration, and Excel download passed. All 167 backend Node tests passed, along with lint/build and template JSON validation.

Deployment: keep `OCR_FIELD_SEQUENCE=1` and set `OCR_PAGE_FIRST=1`; restart/roll the updated worker and use a fresh upload. The local `.env`, local launch helper, example environment and AWS task template now enable that combination. No new secret, dependency or schema migration is required. `OCR_PAGE_FIRST=0` is the explicit rollback to individual Gemini crop requests. Existing Gemini pacing remains 4500 ms; it was not reduced to obtain these results.
