# RapidOCR performance changes — 12 December 2026

## What changed

- Searchable CMS-1500 08/05 forms with validated anchors use PDF text **only to locate fields**, avoiding a duplicate full-page RapidOCR pass. Full-page Tesseract coverage still finds additional populated fields, and every extracted text field still receives independent Tesseract and RapidOCR crop readings. Scanned, skewed, unsupported and unaligned forms retain full-page RapidOCR.
- Known patient street-address cells can bypass neural text detection when the pixels form one unambiguous text band. Original-resolution pixels are retained. Multiple bands, ambiguous crops, blank results or recognition confidence below 90% fall back to the original detector. Tesseract and field agreement rules are unchanged.
- ONNX idle-thread spinning is disabled. Thread counts respect Linux container CPU quotas and simultaneous job lanes. Models and image resolution are unchanged.
- Persistent OCR workers are enabled by default, retaining models rather than document data between jobs.
- Two-reader RapidOCR crop durations and render/persistence durations now report actual elapsed time instead of misleading zeros.

## Same-PDF local comparison

The one-page synthetic test fixture matches the original AWS-uploaded PDF byte-for-byte. These are local measurements, **not post-deployment AWS timings**.

| Measurement | Earlier local baseline | Final local test |
|---|---:|---:|
| First fields visible | 9.848 s | 6.893 s |
| Entire UI processing flow | 59.921 s | 21.049 s |
| Extracted fields | 45 | 45 |
| Needs review | 6 | 6 |
| Correct reference values (32 references) | 27 | 28 |
| Withheld reference values | 5 | 4 |
| Incorrect / missing reference values | 0 / 0 | 0 / 0 |

The Address value was recovered correctly. Progressive display, editing/saving during extraction, reload, and Excel export passed in the browser test. An intermediate layout-only run flagged one extra blank diagnosis cell; the final result retained six review fields. Review counts must not be lowered by suppressing uncertainty.

Additional digital/scanned/skewed synthetic fixtures completed with no incorrect accepted reference values or missing reference fields. Scanned and skewed inputs still need full-page layout OCR and are slower; the searchable-form timing is not a promise for all PDFs. Worker lifecycle/cancellation, crop-layout, CPU-quota, field-publication and accuracy tests passed, as did lint and packaging.

## AWS deployment

Backend-only release; no frontend changes or database migration.

- No new required environment variables.
- Historical speed tests used `OCR_PERSISTENT_WORKERS=1`. For OOM recovery, do not enable model reuse merely for speed: follow [AWS recovery and memory limits](aws-recovery-memory.md), which recommends testing `OCR_PERSISTENT_WORKERS=0` and `OCR_RAPID_MAX_PROCESSES=1`.
- Retain `OCR_FIELD_SEQUENCE=1` for progressive completed-field publication.
- `OCR_PROFILE=1` is recommended temporarily for the first AWS comparison to record stage timings. It is not required for extraction.
- Verify actual task CPU/memory allocation and throttling; repository template defaults do not prove the running task's allocation. Increasing task size is not part of this code change.

The AWS team redeploys manually. The pre-change AWS browser test showed first fields at 113.8 s and completion at 888.8 s, with 45 fields, 8 review items and zero AI calls. **A post-change AWS test remains required after the backend is redeployed.**

Local evidence (ignored test artifacts): `tmp/rapid-before-summary.json`, `tmp/rapid-optimized-qa/summary-2.json`, `tmp/rapid-optimized-qa/restored-final.json`, and `tmp/rapid-regression-qa/`.
