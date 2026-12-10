# Uninterrupted OCR parity benchmark

`single` remains the production default. This test uses the cache-disabled implementation without changing the reader deadlines or verification rules.

## Prior Ovis timeouts

The previous cache-disabled `single` run timed out on two fields in the compact scan and one in the skewed scan. The Windows System log names the transitions as entry to and exit from Modern Standby. The 506/507 events align with the five-second job telemetry gaps. Matching the serialized request order and the model server's elapsed log timestamps assigns the three cancellations to the following fields. The cancellation-to-resume offsets use the model PID-file timestamp and are approximate. [Captured Windows events](../../tmp/ocr-uninterrupted-parity/prior-power-events.json) · [Previous worker records](../../tmp/ocr-memory-study/after/single.json) · [Previous model log](../../tmp/ocr-memory-study/after/single.model.stderr.log) · [Microsoft Modern Standby](https://learn.microsoft.com/en-us/windows-hardware/design/device-experiences/modern-standby)

| Previous PDF and field | Server task | Evidence before standby | Cancellation after resume |
| --- | ---: | --- | ---: |
| Compact scan 09, patient name | 1950 | Active in slot 0 and 54% through prompt processing before a lid-triggered standby of about 95 s | ~1.1 s |
| Compact scan 09, insured ID | 1953 | Active in slot 1 before a roughly 21-minute standby interval | ~0.3 s |
| Skewed regression scan, patient name | 2957 | Active in slot 0 and 97% through prompt processing before two idle/maintenance standby intervals totalling about 44 s | ~0.4 s |

All three requests reached a server slot. Peak client concurrency was one, and total client admission wait across the affected documents was under 0.4 ms. The preceding document queue waits of 230 and 432 seconds ended before the HTTP deadline started. The model server continued with subsequent requests after releasing the cancelled slots. The evidence supports host suspension depriving already-dispatched requests of execution time. It does not isolate ordinary inference speed, CPU contention or a deadline misconfiguration as a cause. The third crop took about 17 seconds to reach 97% prompt progress before the standby intervals. The current deadline remains 60 seconds. Every timed-out field in that run was withheld and marked NEED REVIEW.

## Controlled rerun

From the repository root in PowerShell, run the following on AC with the laptop lid open. The launcher requests Windows idle-sleep prevention only for the life of the benchmark. Explicit sleep, a closed lid and power loss can still interrupt it. The power request, the wall and monotonic sample clocks and the Windows event log provide independent evidence of host availability. [Windows power requests](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-powersetrequest)

```powershell
./scripts/ocr-soak.ps1 -OutputDirectory tmp/ocr-uninterrupted-parity -FixtureDirectory tmp/ocr-capped-soak/fixtures -PreventSleep
```

Use a fresh output directory on subsequent runs. The test needs the repository Python environment, the disposable PostgreSQL QA runner, and the local llama.cpp model assets documented in the [previous soak report](../ocr-capped-soak-test.md). Both arms use the original 36 input hashes in the same six waves, three simultaneous users, one OCR document worker slot, two CPUs and an 8-GiB shared Windows Job Object. The model uses two threads and two slots with `--cache-ram 0`; a fresh model starts for each mode. PostgreSQL runs outside the job. The QA harness records field timings and review messages alongside the existing three-reader evidence. Timing and request IDs are excluded from exact parity.

## Results and readiness

**Local validation is ready to proceed to AWS staging with `single`.** Both arms completed the full corpus, matched every field and cleared the local interruption and memory checks. The throughput comparison includes a power-source change during `independent`, so the observed difference should not be used as an estimate of the effect of batching.

| Metric | `single` | `independent` |
| --- | ---: | ---: |
| PDFs completed / failed | 36 / 0 | 36 / 0 |
| Bulk elapsed time | 30 min 52 s | 36 min 45 s |
| Completed PDFs/min | 1.166 | 0.980 |
| Ovis requests completed / timed out | 390 / 0 | 390 / 0 |
| NEED REVIEW text fields | 153 | 153 |
| Document retries | 0 | 0 |
| Peak job commit | 3,319 MiB | 3,345 MiB |
| Wave 1 → 6 median job commit | 1,505 → 1,528 MiB (+23 MiB) | 1,528 → 1,539 MiB (+11 MiB) |
| Peak model private memory | 1,094 MiB | 1,113 MiB |
| Longest telemetry interval | 5.060 s | 5.077 s |

### Wave timing and memory

Each wave completed six PDFs. Memory uses the last sample at or before the start, the last in-wave sample, the in-wave median and the in-wave sampled peak. The run-level peak above comes from the Windows kernel counter and includes allocations between samples.

| Wave | Text fields per mode | Wall seconds, `single` / `independent` | `single` start / end / median / sampled peak (MiB) | `independent` start / end / median / sampled peak (MiB) |
| --- | ---: | ---: | ---: | ---: |
| 1 | 99 | 523.88 / 505.44 | 1,153 / 1,540 / 1,505 / 2,873 | 1,161 / 1,527 / 1,528 / 2,903 |
| 2 | 48 | 196.99 / 194.08 | 1,540 / 1,514 / 1,514 / 2,356 | 1,527 / 1,557 / 1,555 / 2,215 |
| 3 | 99 | 521.39 / 543.99 | 1,514 / 1,514 / 1,533 / 2,881 | 1,557 / 1,541 / 1,556 / 2,910 |
| 4 | 48 | 203.55 / 224.43 | 1,514 / 2,045 / 1,548 / 2,296 | 1,541 / 1,576 / 1,575 / 2,295 |
| 5 | 48 | 201.90 / 391.41 | 2,045 / 1,541 / 1,518 / 2,206 | 1,576 / 1,574 / 1,572 / 2,263 |
| 6 | 48 | 203.77 / 344.46 | 1,541 / 1,529 / 1,528 / 2,206 | 1,574 / 2,055 / 1,539 / 2,293 |

Wave medians stayed within 43 MiB in `single` and 47 MiB in `independent`. The elevated boundary samples reflect measurements near ongoing work. Median worker RSS after document cleanup ranged from 224–238 MiB in `single` and 221–247 MiB in `independent`. Both job counters dropped to zero at teardown. This scope supports memory stability for this corpus and one document slot. Larger PDFs, more slots and extended runtimes still need measurement.

### Latency and per-reader timings

Each triplet is p50 / p95 / p99 in seconds using nearest ranks. Document processing runs from worker start through commit. Ready latency includes upload and queueing. Queue wait runs from admission to worker assignment. Crop timings are per observed reader and field. Summed reader durations include overlap and cannot be added to estimate document wall time.

| Timing | `single` | `independent` |
| --- | --- | --- |
| Document processing | 33.74 / 195.57 / 196.62 | 33.87 / 187.76 / 228.63 |
| Upload to ready | 133.96 / 521.25 / 523.73 | 167.54 / 505.29 / 543.85 |
| Document queue wait | 71.74 / 329.81 / 336.40 | 102.56 / 314.92 / 317.32 |
| RapidOCR crop | 0.147 / 0.453 / 11.131 | 0.175 / 0.683 / 12.331 |
| Tesseract crop | 0.177 / 1.061 / 1.715 | 0.204 / 1.213 / 2.134 |
| OvisOCR3 crop | 3.111 / 5.235 / 10.538 | 7.517 / 17.328 / 25.154 |
| Ovis server execution | 3.102 / 5.214 / 10.520 | 6.752 / 13.639 / 18.150 |

Page inference totalled 299.38 / 363.06 seconds for RapidOCR and 84.46 / 92.52 seconds for Tesseract in `single` / `independent`. Summed crop durations in the same order were 153.20 / 179.27 seconds for RapidOCR, 119.87 / 138.40 seconds for Tesseract, and 1,327.29 / 3,158.91 seconds for Ovis. Peak document queue depth was five in both modes. Total client inference admission wait for any one document stayed below 0.5 ms.

### Host availability and performance anomaly

Windows recorded no standby, resume, unexpected reboot, clock-change or processor-throttling event in the audited window. The two clocks differed by at most 6 ms between samples. The power log did record three AC changes during `independent`. Wave three included a 61-second switch to battery and back. The laptop switched to battery again 49 seconds before wave five and remained on battery through the end. [Host event audit](../../tmp/ocr-uninterrupted-parity/host-events.json) · [Power-source transitions](../../tmp/ocr-uninterrupted-parity/power-source-transitions.json)

The first four waves took 24.10 minutes in `single` and 24.47 minutes in `independent`. The final two waves took 6.76 and 12.26 minutes respectively. During those last two waves, job CPU use was about 90% of its cap in `single` and 51–53% in `independent`. RapidOCR page processing and Ovis crop requests both slowed. The power-source change coincided with the slowdown. This single pass cannot separate battery policy, other host activity and mode effects. It establishes uninterrupted functional parity and leaves a causal throughput comparison pending on a host with a fixed power source.

### Exact parity, review and recovery

The paired runs matched **390/390 text field records and 390/390 review decisions and accepted values** across all 36 PDFs. All field IDs, crop coordinates, raw text, normalized values and reader states matched. Both modes also matched all 390 field records from the previous cache-disabled `independent` run, including the three earlier timeout fields.

Each mode flagged 153 fields. There were 86 disagreements and 67 fields with at least one reading that failed validation. The same fields also carried secondary missing-value messages for 34 patient names, 13 total charges and three insured IDs. Those messages overlap the 153 fields. The harness checks that disputed and incomplete readings cannot be published as agreement. The corpus verifies parity and rule enforcement. It does not establish a field-level accuracy rate against an independently annotated ground truth.

The run recorded one successful commit per completed PDF, with no automatic retries or recovery events. The same extraction configuration previously passed six separate local fault cases, including duplicate delivery, incomplete model replies, crop-process retry, worker restart and PostgreSQL lease recovery. Those faults were deliberately kept out of this uninterrupted timing run. [Local recovery evidence](../../tmp/ocr-memory-study/recovery.json)

### AWS staging recommendation

Proceed with `single` on a disposable 2-vCPU / 8-GiB Linux staging task. The checked-in task contains only the portal container. Before deploying the staging benchmark, add the loopback Ovis service with the pinned server and model files, `--cache-ram 0` and `OCR_OVIS_ORIGIN`, then confirm that all three readers are active. Repeat the corpus under steady power and load, inspect Linux cgroup memory, and exercise task replacement and managed PostgreSQL recovery. No AWS staging run has been executed.

The local run used Node 24.21.0, Python 3.12.14 and llama.cpp build 13098, commit `7b9a6d7ec`. [Corpus hashes](../../tmp/ocr-uninterrupted-parity/corpus.json) · [Model checksums](../../tmp/ocr-uninterrupted-parity/model-checksums.json) · [Computed measurements](../../tmp/ocr-uninterrupted-parity/comparison.json)

[Single field and document evidence](../../tmp/ocr-uninterrupted-parity/single.json) · [Independent field and document evidence](../../tmp/ocr-uninterrupted-parity/independent.json) · [Single job telemetry](../../tmp/ocr-uninterrupted-parity/single.resources.ndjson) · [Independent job telemetry](../../tmp/ocr-uninterrupted-parity/independent.resources.ndjson)
