# Cache-disabled OCR soak and recovery assessment

## Evidence and decision

Both cache-disabled soaks completed without a failed PDF and showed stable memory across the workload. Exact three-reader parity still has three exceptions. The checked-in staging task also needs a third-reader service. The production default is `single`. The extraction comparison rules were left in place.

The Windows soak is configured for two logical CPUs on separate cores and an 8-GiB shared job-wide commit limit. Each mode uses one OCR worker slot and a fresh CPU-only model server with two slots. Three users submit six PDFs per wave. The retest uses the original PDF bytes and wave order, disables llama.cpp's RAM prompt cache, and includes the previously documented inference and image-cleanup changes. PostgreSQL runs outside the benchmark job. [Original soak](../ocr-capped-soak-test.md) · [Memory investigation](memory-and-inference-investigation.md)

## Bulk completion and timeouts

| Run | Completed | Failed | Elapsed (min) | PDFs/min | Ovis timeouts | NEED REVIEW fields |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Cache enabled, `single` | 35/36 | 1 | 40.07 | 0.87 | 1 | 150 |
| Cache enabled, `independent` | 26/36 | 10 | 33.60 | 0.77 | 6 | 116 |
| Cache disabled, `single` | 36/36 | 0 | 60.25 | 0.60 | 3 | 155 |
| Cache disabled, `independent` | 36/36 | 0 | 31.06 | 1.16 | 0 | 153 |

All four runs recorded six waves and zero automatic document retries. The enabled baseline's timeout counts come from matching unavailable fields and model cancellations at the 30-second deadline. The updated worker counts deadline expirations explicitly. NEED REVIEW totals cover persisted fields and depend on how many documents completed.

Throughput is completed PDFs divided by observed wall time. Updated `independent` completed the entire batch at about 50% more PDFs per minute than its enabled-cache baseline. In the first four waves, where both `independent` runs completed the same 24 PDFs, throughput increased by about 28%. The updated `single` elapsed time includes a host interruption described below.

## Memory by wave

Values are median committed memory in MiB. The peak column uses the Windows kernel's job peak counter, including teardown. The original peak counter briefly reported 8,228 MiB against the configured 8,192-MiB limit. The sampled current-commit peaks stayed below the limit.

| Run | Wave 1 | Wave 2 | Wave 3 | Wave 4 | Wave 5 | Wave 6 | Wave 1 → 6 change | Peak |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Cache enabled, `single` | 2,587 | 3,945 | 4,779 | 6,149 | 6,643 | 7,246 | +4,659 | 8,228 |
| Cache enabled, `independent` | 2,768 | 4,396 | 5,643 | 7,021 | 7,752 | 7,891 | +5,123 | 8,228 |
| Cache disabled, `single` | 1,503 | 1,540 | 1,565 | 1,554 | 1,563 | 1,556 | +53 | 3,324 |
| Cache disabled, `independent` | 1,532 | 1,545 | 1,552 | 1,567 | 1,546 | 1,554 | +22 | 3,344 |

Peak job commit fell by 60% in `single` and 59% in `independent`. Each disabled-cache mode had more than 4,800 MiB of headroom at its observed peak. The isolated 24-crop probe confirmed the cache effect. Model private memory grew by 943 MiB with the cache enabled and 11 MiB with it disabled, with all 24 raw replies matching. [Probe data](../../tmp/ocr-memory-study/probe.ndjson)

### Cache-disabled wave detail

| Wave | `single` job start / end / sampled peak (MiB) | `independent` job start / end / sampled peak (MiB) | Model median private memory, `single` / `independent` (MiB) | Worker median RSS after cleanup, `single` / `independent` (MiB) |
| --- | ---: | ---: | ---: | ---: |
| 1 | 1,374 / 1,526 / 2,832 | 1,150 / 1,550 / 2,812 | 1,050 / 1,075 | 221 / 224 |
| 2 | 1,526 / 1,521 / 2,293 | 1,550 / 1,533 / 2,232 | 1,051 / 1,075 | 228 / 235 |
| 3 | 1,521 / 1,541 / 2,741 | 1,533 / 1,541 / 3,344 | 1,071 / 1,077 | 220 / 235 |
| 4 | 1,541 / 1,552 / 2,239 | 1,541 / 2,058 / 2,232 | 1,074 / 1,078 | 222 / 238 |
| 5 | 1,552 / 1,580 / 2,319 | 2,058 / 1,543 / 2,385 | 1,074 / 1,075 | 216 / 239 |
| 6 | 1,580 / 1,555 / 2,313 | 1,543 / 1,554 / 2,236 | 1,094 / 1,094 | 210 / 237 |

Wave boundaries use the last five-second sample at or before the boundary and can include in-flight allocations. The wave-four `independent` endpoint of 2,058 MiB fell to 1,543 MiB by the end of wave five. Both job traces reached zero committed bytes at teardown. A longer workload, multipage documents and additional document slots can produce different memory peaks. Windows job commit does not measure Linux file-backed model pages the way a cgroup does.

## Latency and exact three-reader parity

All triplets are p50 / p95 / p99 in seconds. Processing is worker time through commit for completed documents. Ready latency includes upload and queueing. Queue wait is time from acceptance to worker assignment. Model timings use completed server requests.

| Run | Processing | Ready latency | Queue wait | Model |
| --- | --- | --- | --- | --- |
| Cache enabled, `single` | 45.77 / 260.42 / 283.27 | 178.76 / 636.06 / 727.87 | 95.17 / 421.07 / 467.05 | 3.47 / 6.17 / 8.62 |
| Cache enabled, `independent` | 46.19 / 281.06 / 299.82 | 177.69 / 632.06 / 697.42 | 79.94 / 397.25 / 595.16 | 6.41 / 10.05 / 12.04 |
| Cache disabled, `single` | 36.18 / 302.19 / 1,422.26 | 136.04 / 734.62 / 1,652.44 | 95.17 / 408.24 / 432.15 | 3.13 / 5.13 / 12.24 |
| Cache disabled, `independent` | 33.59 / 194.44 / 199.55 | 135.75 / 518.26 / 529.95 | 98.82 / 325.73 / 494.69 | 5.70 / 8.83 / 24.21 |

The updated `single` run includes a 21-minute gap in five-second telemetry during wave two with about six seconds of recorded CPU use. That gap affects wall-clock throughput and long-tail latency. The cause of the host interruption was not captured. In waves 1, 4 and 5, both `single` runs completed the same 18 PDFs and had continuous telemetry. Those waves took 21.30 minutes with the cache enabled and 17.18 minutes with it disabled, about 24% higher throughput. This subset is a separate comparison.

| Comparison | Comparable PDFs | Exact three-reader fields | Matching review decisions and accepted values |
| --- | ---: | ---: | ---: |
| Enabled-cache modes | 26 | 305/310 | 306/310 |
| Disabled vs enabled, `single` | 35 | 378/382 | 380/382 |
| Disabled vs enabled, `independent` | 26 | 304/310 | 306/310 |
| Disabled-cache modes | 36 | 387/390 | 388/390 |

The harness matched input hashes, field identifiers, crop geometry, raw text, reader state, normalized readings, accepted values and review decisions. Across the disabled-cache modes, RapidOCR and Tesseract matched on all 390 fields, as did Ovis on all 387 fields for which both modes returned a reading. Three additional Ovis timeouts in `single` affected two PDFs. The patient-name field on the compact scan still required review in both modes. Its insured ID and the skewed scan's patient-name field were withheld and flagged by `single`, while `independent` passed both fields with complete matching evidence. Each completed disabled-cache run recorded 390 field comparisons and 390 Ovis request attempts. All incomplete model outputs stayed subject to NEED REVIEW.

## Recovery

All six recovery cases ran to completion in both configurations. The updated run used `independent` against a disposable local PostgreSQL database and a cache-disabled model server, separately from the capped bulk soak.

| Case | Original result | Cache-disabled result |
| --- | --- | --- |
| Duplicate notification and upload | HTTP 409 for duplicate upload, one successful commit | Four notifications during processing and three after commit. Duplicate upload returned HTTP 409. One commit and no recomputation. |
| Injected deadline | Request closed at 30.01 s | Request closed at 60.02 s. The affected field was withheld and flagged NEED REVIEW. The other seven fields were preserved and the document committed once. |
| Truncated model reply | Affected field required review | The incomplete response was withheld and flagged NEED REVIEW. The other seven fields were preserved and the document committed once. |
| Crop process killed and explicit retry | Same document ID, 34 fields recovered in 137.05 s | The failed attempt recorded zero successful commits and export returned HTTP 409. The retry returned HTTP 202, kept the same document ID, matched the original 34 fields and committed once in 115.31 s. |
| OCR worker killed | Healthy after 4.34 s, interrupted document recovered in 25.54 s | Healthy after 3.91 s. The interrupted document recovered in 24.96 s with a single commit, and the already completed witness stayed unchanged. |
| PostgreSQL advisory lease terminated | Healthy after 3.40 s, interrupted document recovered in 22.30 s | Healthy after 2.87 s. The interrupted document recovered in 24.79 s with a single commit, and the already completed witness stayed unchanged. |

PostgreSQL stores the durable queue and the worker uses a private HTTP notification. The database fault exercised lease loss and restart on the local server. Managed RDS failover, Linux task replacement and fault recovery under the 2-vCPU / 8-GiB cap still need validation. [Original recovery evidence](../../tmp/independent-load-faults.json) · [Cache-disabled recovery evidence](../../tmp/ocr-memory-study/recovery.json)

## AWS staging gate

The checked-in AWS task definition contains only the portal container and provides no OvisOCR3 endpoint or model container. That is a deployment blocker for the evaluated three-reader configuration. Prepare a staging task with a loopback model service, pinned weights and projector, `--cache-ram 0` and `OCR_OVIS_ORIGIN`. Verify that the task produces all three reader records before any staging benchmark. [AWS template](../../deploy/aws-cloudformation.json) · [AWS runbook](../AWS_DEPLOYMENT.md)

The next milestone is an uninterrupted capped `single` replay targeting the two affected PDFs, followed by a matched replay of the full corpus to establish exact three-reader parity and a meaningful latency tail. Once the local gate passes, use a disposable AWS staging stack to measure Linux cgroup memory, single-task replacement and managed PostgreSQL recovery using synthetic claims. A production pilot requires results from those checks.

[Cache-disabled `single` records](../../tmp/ocr-memory-study/after/single.json) · [Cache-disabled `independent` records](../../tmp/ocr-memory-study/after/independent.json) · [Computed comparison](../../tmp/ocr-memory-study/after/comparison.json) · [Single resource trace](../../tmp/ocr-memory-study/after/single.resources.ndjson) · [Independent resource trace](../../tmp/ocr-memory-study/after/independent.resources.ndjson)

**NOT READY: Further local fixes required.**
