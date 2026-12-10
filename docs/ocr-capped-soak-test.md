# Bulk OvisOCR3 soak under a 2-CPU and 8-GiB limit

**Keep `single` as the production default.** `independent` completed fewer PDFs per minute across the full soak, reached memory pressure earlier, and failed exact three-reader parity.

## Setup

The test uses one Windows Job Object per mode. It restricts the entire model and portal process trees, including the lightweight QA driver, to two logical CPUs on distinct physical cores and a combined memory commit limit of 8 GiB. The launcher and the PostgreSQL server are outside that limit. The portal and model share the cap. Windows enforces job affinity and the job-wide committed-memory limit. This is a local resource-constrained run and does not use the Linux Fargate image. [Windows affinity limits](https://learn.microsoft.com/en-us/windows/win32/api/winnt/ns-winnt-jobobject_basic_limit_information) · [Windows job memory limits](https://learn.microsoft.com/en-us/windows/win32/api/winnt/ns-winnt-jobobject_extended_limit_information)

Both modes use one document worker slot, two OCR inference threads, a fresh CPU-only llama.cpp server with two slots and two model threads, OvisOCR3 Q8_0 and its F16 vision projector. The driver uses a disposable local PostgreSQL database per mode. There are six successive waves per mode, each with three logged-in users uploading two PDFs as an owner-scoped batch. The next wave begins as soon as the previous wave drains.

The fixed workload contains 36 identical PDF inputs per mode. It includes the original [digital](../test/fixtures/legacy-A-digital.pdf) and [scanned](../test/fixtures/legacy-B-scan.pdf) regressions, one additional [digital](../test/fixtures/legacy-B-digital.pdf) and one [skewed scan](../test/fixtures/legacy-B-skew.pdf), plus 32 distinct compact synthetic digital and scanned claims. The harness forces fresh extraction and compares document hashes, field IDs, source boxes, raw readings, reader states, normalized values, accepted values and review decisions. Each detected text field must have three reader records and a unique Ovis request. Checkbox extraction is outside the three-reader text comparison.

The launcher samples native job-wide committed memory and cumulative CPU time every five seconds. The job peak is the kernel's running maximum, including intervals between samples. Windows committed memory and Linux cgroup memory accounting differ, particularly for file-backed model mappings. Bulk throughput is completed documents divided by measured wave-sequence wall time, including queueing. The extraction comparator and production default are outside the test changes.

## Measured results

| Mode | Docs ready / submitted | Fields / Ovis requests | Elapsed (min) | Docs/min | p95 ready / queue (s) | Mean CPU of cap | Peak committed (MiB) | First to last wave median (MiB) | Needs review | Failed / retried |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| single | 35 / 36 | 382 / 382 | 40.07 | 0.87 | 636.1 / 421.1 | 78.4% | 8228 | 2587 → 7246 | 150 | 1 / 0 |
| independent | 26 / 36 | 310 / 310 | 33.60 | 0.77 | 632.1 / 397.3 | 78.2% | 8228 | 2768 → 7891 | 116 | 10 / 0 |

Across all 36 submissions, `independent` completed **11.4% fewer PDFs per minute**. Its run ended 6 minutes 28 seconds earlier with nine additional failed documents. The worker recorded one simultaneous Ovis request in `single` and two in `independent`.

Exact three-reader and review parity matched **23/26** documents with evidence in both modes, with 5 differing recorded fields. Review decisions and accepted values matched for **23/26** comparable documents. The remaining 10 of 36 documents lacked a successful extraction in at least one mode and could not be compared. There were 1 and 6 unavailable model readings in single and independent, respectively.

### Bulk waves

| Wave | Mode | Elapsed (min) | Docs/min | Fields | Peak queued | Sampled peak committed (MiB) | Median committed (MiB) | Samples |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | single | 12.13 | 0.49 | 99 | 5 | 3995 | 2587 | 145 |
| 1 | independent | 11.63 | 0.52 | 99 | 5 | 4078 | 2768 | 139 |
| 2 | single | 4.43 | 1.35 | 48 | 5 | 4629 | 3945 | 54 |
| 2 | independent | 4.53 | 1.32 | 48 | 5 | 5086 | 4396 | 55 |
| 3 | single | 10.60 | 0.57 | 99 | 5 | 6278 | 4779 | 127 |
| 3 | independent | 10.54 | 0.57 | 99 | 5 | 7206 | 5643 | 126 |
| 4 | single | 4.59 | 1.31 | 48 | 5 | 6899 | 6149 | 55 |
| 4 | independent | 4.32 | 1.39 | 48 | 5 | 7790 | 7021 | 52 |
| 5 | single | 4.58 | 1.31 | 48 | 5 | 7293 | 6643 | 55 |
| 5 | independent | 1.94 | 1.03 | 16 | 5 | 8132 | 7752 | 23 |
| 6 | single | 3.72 | 1.34 | 40 | 5 | 8030 | 7246 | 44 |
| 6 | independent | 0.63 | 0.00 | 0 | 5 | 8028 | 7891 | 7 |

Both modes completed every document in the first four waves. Over those same 24 PDFs, `single` took 31.76 minutes and `independent` took 31.02 minutes. The candidate's throughput was 2.4% higher for these waves.

## Three-reader parity

Across the 310 comparable fields, field counts, IDs, crop coordinates, RapidOCR readings and Tesseract readings matched exactly. The complete three-reader record matched on 305 fields. All five differences came from Ovis timeouts in `independent`. Four changed the review decision, and one field already needed review in `single`. The affected PDFs were the original scanned regression, the additional digital claim, and the skewed scan. The original digital regression matched exactly. Both modes also timed out on the patient-name field of the original scanned regression.

Every persisted field had evidence from all three readers and a unique Ovis request. Server logs show 381 completed model requests and one cancellation in `single`, and 304 completed requests and six cancellations in `independent`. Under the existing comparison rules, every disagreement or incomplete reading in a persisted extraction was withheld and marked NEED REVIEW. The ten documents that lacked evidence in at least one mode had a visible error status and could not be checked for parity.

## Memory growth and limits

Median committed memory rose from 2,587 to 7,246 MiB in `single` and from 2,768 to 7,891 MiB in `independent`. Both were still rising in the last wave. Across the first four waves, while both modes still completed the same inputs, the median increased by about 3,562 MiB in `single` and 4,253 MiB in `independent`. In wave four, the candidate median was 872 MiB higher.

`independent` first failed in wave five and completed zero documents in wave six. `single` failed only its last document. Those failures occurred during page OCR, before field requests began, near the configured memory limit. The trace establishes the timing and memory pressure. The underlying page OCR error was not captured. The largest five-second current-commit samples were 8,030 MiB for `single` and 8,132 MiB for `independent`. The Windows job peak counter reported 8,228 MiB for each mode against the 8,192-MiB configured limit. These are job-level measurements and do not establish a per-process leak.

The soak covers one sequence per mode on the same local Windows host. It measures local behavior under enforced limits. AWS Fargate memory and throughput remain unverified. The extraction comparison rules and production configuration were unchanged. All 68 Node tests, lint and type checking passed.

## Reproduction

Run `./scripts/ocr-soak.ps1` from the repository in PowerShell. It expects the repository Python environment, the local PostgreSQL QA setup in `.env.qa`, and the pre-existing disposable database runner, model files and llama.cpp executable in `tmp/ovis-runtime`. It writes wave checkpoints and resource traces to `tmp/ocr-capped-soak`.

[Single results](../tmp/ocr-capped-soak/single.json) · [Independent results](../tmp/ocr-capped-soak/independent.json) · [Single resource samples](../tmp/ocr-capped-soak/single.resources.ndjson) · [Independent resource samples](../tmp/ocr-capped-soak/independent.resources.ndjson)
