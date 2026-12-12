# AWS recovery and RapidOCR memory limits

Deploy both frontend and backend together. No database migration is required.

For the memory-constrained AWS test use:

```env
OCR_JOB_CONCURRENCY=1
OCR_FIELD_PROCESSES=1
OCR_RAPID_MAX_PROCESSES=1
OCR_PERSISTENT_WORKERS=0
```

`OCR_RAPID_MAX_PROCESSES` (new; default 1, range 1–4) limits resident RapidOCR Python processes across all document slots. Page and crop tasks share that budget. A lane closes its old process before switching between page and crop model settings, preventing both models from staying resident in one lane. This does not limit the separate Tesseract reader, rendering subprocesses or Ovis service.

`OCR_PERSISTENT_WORKERS=0` now closes the Python process after each OCR stage, including the last stage. With `1` (the existing default), the scheduler reuses a same-role process until a role switch or shutdown, within the same global process limit. The field-process default is now 1.

At a limit of one, full-page RapidOCR and field RapidOCR do not overlap. Fields still publish progressively as completed, but the first field can appear later while full-page reading finishes. Do not claim an extraction-speed improvement from this stability configuration. Raising the limit to 2 is a separate capacity decision after measuring real AWS memory headroom.

Frontend recovery preserves the last displayed pages and drafts when a newer HTTP response lacks pages, contains malformed pages, regresses field readiness, or has an older document version. A recovery banner distinguishes retained results from current backend progress. Saving and AI actions pause until matching field identities and current versions return; retained results are not treated as a newly complete document. Missing pages in correction responses produce a recoverable error rather than crashing React. Ordinary in-progress fields remain editable when the backend is healthy.

Before declaring the AWS OOM issue resolved, test the same PDF and simultaneous uploads while recording the container/task memory peak, exit reason, restart count and completed-field continuity. The process limit bounds model duplication; it cannot guarantee the entire task fits an unknown memory allocation. Keep Ovis on its existing independent on-demand configuration.
