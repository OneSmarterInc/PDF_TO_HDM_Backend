# Local parallel OCR / API verification trial

Date: 11 December 2026. Benchmarked locally; source publication authorized after
the trial. No AWS deployment was performed.

## What changed

After rendering, each page can move into field extraction as soon as both of
its page OCR readings are ready. It no longer has to wait for OCR on every
other page. Python emits a page-ready event only after writing that page's
RapidOCR output.

When a field's original image crop is written, the existing crop stream sends
it to the API queue immediately, before RapidOCR reads the crop variants.
The queue has a bounded number of active requests. Responses remain attached
to their page number and field index, regardless of response order.

Tesseract retains its existing page-before-crop order on its single retained
worker. This prevents simultaneous calls from changing its segmentation
settings and preserves its adaptive state and retry sequence. While Tesseract
reads later pages, earlier-page RapidOCR crops and API requests can run.

The coordinator waits for page OCR, crop OCR, Tesseract retries and all API
readings before applying the existing comparison and final validation rules.
Unknown or duplicate response mappings fail explicitly. Missing, unreadable,
rate-limited and timed-out API readings are not treated as agreement.

No changes were made to comparison thresholds, prompts, crop resolution,
normalization, NEED REVIEW rules, or frontend components. The three readers
remain RapidOCR, Tesseract and the selected API/local model. Local-model
scheduling is unchanged by this API-only trial.

## The confirmed Gemini quota

The supplied Google AI Studio screenshot shows this project's limits:

- 15 requests/minute, with observed usage of 20.
- 250,000 input tokens/minute, with displayed usage around 19,900.
- 500 requests/day, with displayed usage of 45 at screenshot time.

The first benchmark received HTTP 429 in both modes. Concurrency alone cannot
prevent that. A new optional worker-wide gap between API starts allows pacing.
The fair follow-up uses 4,500 ms between starts (about 13.3/minute), in both
modes. This leaves some headroom but does not coordinate other applications
using the same project or separate backend worker processes.

The mixed fixture requires 67 API calls. At this quota, those calls alone span
roughly five minutes with the conservative pacing. Parallel OCR can overlap
some of that time; it cannot remove the provider's throughput limit. These
are image-reading requests, separate from browser status polling.

## Benchmark method

- Same machine, synthetic PDF bytes, Gemini model and crop prompts.
- Isolated local databases and test accounts; no production data changes.
- Existing persistent Python workers enabled in both versions to isolate the
  scheduling change.
- Baseline: all-page OCR barrier, one API lane.
- Parallel: per-page readiness, two API lanes.
- All local OCR variants and retries retained.
- Server total excludes browser polling delay; API tail wait measures how
  long processing waits for API work after the local readings finish.
- One run per condition is a trial, not a statistical performance guarantee
  or a prediction for the AWS two-vCPU server.

### Initial unpaced runs: not valid evidence of successful speedup

| PDF | Baseline total | Parallel total | Baseline / parallel unavailable API readings |
| --- | ---: | ---: | ---: |
| Single digital page | 96.6 s | 64.5 s | 12 / 16 of 34 |
| Digital + scanned pages | 126.0 s | 91.4 s | 46 / 45 of 67 |

All unavailable readings in these runs were HTTP 429, with no API timeouts.
Fast rejected requests make these totals misleading as an optimization result.
In the mixed parallel run, the first API request started about 37.7 seconds
after processing began, before page OCR finished at about 71.8 seconds.
The observed API peak was two requests; the baseline peak was one.

### Paced live comparison

Both runs completed on the same two-page file (digital A + scanned B), with
4,500 ms pacing and 67 API requests each.

| Measurement | Baseline | Parallel |
| --- | ---: | ---: |
| Server total processing | 384.99 s (6m 25s) | 350.75 s (5m 51s) |
| Browser-observed completion, including polling | 388.44 s | 354.79 s |
| First API request after processing begins | 82.31 s | 51.25 s |
| Page OCR wall time | 67.50 s | 70.53 s |
| API tail wait after local readers finish | 275.47 s | 254.71 s |
| Sum of HTTP request durations (not wall time) | 136.09 s | 130.21 s |
| Peak API requests in flight | 1 | 2 |
| API begins before all page OCR finishes | No | Yes |
| HTTP 429 / timeouts | 0 / 0 | 0 / 0 |
| Successful API readings | 64 | 65 |
| HTTP 503 unavailable readings | 3 | 2 |

The measured total reduction was **34.25 seconds, or 8.9%**. Stage durations
overlap and must not be added together. The parallel run started API reading
about 32 seconds before its page OCR finished. Page OCR itself became slightly
slower during overlap, demonstrating why additional CPU concurrency needs an
AWS benchmark rather than assuming a proportional speedup.

### Extraction accuracy and exact-output limits

Against 64 known reference values in the synthetic fixtures, **both runs
returned 51 correct values, withheld 13 for review, and returned zero incorrect
values**. These are fixture-specific checks, not a general accuracy guarantee.
Optional blank fields and checkbox fields are outside that 64-value score.

Across all 89 fields, local OCR evidence was identical, including confidence
values and retry attempts. After excluding timestamps, durations, request IDs
and raw JSON formatting, 84 fields were fully identical. The five differences
were all API availability differences caused by HTTP 503:

- Page 1, Service 1 CPT: baseline 503; parallel read 99213.
- Page 2, Patient name: baseline read; parallel 503.
- Page 2, Address: baseline 503; parallel read.
- Page 2, Balance due: baseline 503; parallel read.
- Page 2, ICD-9 diagnosis 2: baseline read 401.9; parallel 503.

Only two displayed value/review decisions changed: the CPT became confirmed,
and diagnosis 2 became NEED REVIEW. The other three were already withheld
because the remaining evidence did not satisfy the unchanged comparison rules.
Thus **87 of 89 final decisions matched**; the live outputs were not identical.
The same 67 fixed evidence sets did produce identical outputs in the
deterministic scheduling test. No claim is made that every live provider
response will be available or identical between runs.

This is a useful local optimization, but the current free-tier RPM limit is
now the main throughput constraint for these field-by-field API requests.
Keep the trial opt-in and remeasure on AWS before deciding to deploy it.

## Verification checks

The initial live comparisons found identical RapidOCR and Tesseract evidence,
including their confidence values and retry attempts, across both modes.
The mixed PDF used 134 RapidOCR crop-variant calls, 67 Tesseract crop calls,
62 Tesseract retries and 67 model requests in each mode.

A separate deterministic test replayed the same 67 recorded evidence sets
with one and two API lanes. Responses completed in different orders, but the
final verification output was identical. Unavailable readings never became
agreement. This is a scheduling/verification test, not a live model accuracy
or speed measurement.

Regression checks: 114 Node tests, 14 Python tests, ESLint, TypeScript checking
and build passed. The subprocess tests require normal Windows process-control
permissions to terminate their own child processes; the full suite passed
when run with those permissions.

Tests cover early dispatch before a later page is ready, bounded producers,
ordered Tesseract input, out-of-order API responses, cancellation while waiting
for another page, producer cleanup, empty pages, missing readings, API pacing
and existing verification cases.

## Local configuration

### Provider compatibility follow-up

OpenAI, Claude and Gemini all use the same external-reader streaming,
concurrency, pacing and three-reader comparison path. The provider adapters
translate authentication, image payloads and responses to/from the native
provider APIs; the verification rules do not branch by provider.

The provider/pipeline regression subset passed 41 tests, including a new
three-provider matrix for agreement, disagreement, blank/null/malformed/
duplicate/truncated responses and HTTP 401, 429 and 503. A mixed-provider
concurrency test also verified the shared cap and out-of-order response
mapping. These are simulated-response tests; only Gemini was exercised with
a live key in the benchmark above.

The selected key must have access to the configured vision model. Model
overrides are `OCR_OPENAI_MODEL`, `OCR_CLAUDE_MODEL` and `OCR_GEMINI_MODEL`;
a key alone does not select an arbitrary model or add a new provider.
Request pacing is shared across providers in this worker and is not automatic
quota discovery. The 4,500 ms example is based on the supplied Gemini quota,
not a guarantee for every OpenAI, Claude or Gemini account.

The trial remains opt-in. Restart the OCR worker after changing its environment:

```dotenv
OCR_STREAM_API_VERIFICATION=1
OCR_API_CONCURRENCY=2
OCR_API_MIN_INTERVAL_MS=4500
# Existing independent opt-in, enabled in both benchmark modes:
OCR_PERSISTENT_WORKERS=1
```

For the comparison baseline, set streaming to 0 and API concurrency to 1,
keeping the same 4,500 ms pacing and persistent-worker setting.

API concurrency supports 1–4; pacing supports 0–60,000 ms. The inference
deadline starts after queue/pacing waits. The existing crop retry and
composite fallback behavior is preserved. Existing HTTP 429 behavior remains
an unavailable reading requiring review; this change does not add unlimited
HTTP retries or bypass provider limits.

The normal preview and production deployment have not been restarted or
reconfigured by the isolated benchmark. No frontend changes were made.

## Local evidence

- Initial live outputs and profiles: `tmp/parallel-api-benchmark/`.
- Paced outputs and profiles: `tmp/paced-api-benchmark/`.
- Recorded-evidence result: `tmp/parallel-api-benchmark/replay-verification.json`.
- Comparison helper: `tmp/compare-api-benchmark.mjs`.
- Isolated harness: `tmp/paced-api-benchmark.mjs`.

These temporary artifacts are ignored by Git. They contain synthetic
documents and diagnostics, not API keys. The connected key is transferred
in memory and encrypted for the disposable test account.
