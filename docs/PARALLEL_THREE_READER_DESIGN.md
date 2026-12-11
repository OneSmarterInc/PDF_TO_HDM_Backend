# Opt-in three-reader coordinator: dependency map and design

Investigation completed before implementation, 11 December 2026.
Baseline backend: f342ba9. Frontend: bfd3a1a.
This task authorizes local work only: no commit, push, deployment, environment
change to deployed services, or restart of the normal preview.

## Actual source path

| Stage | Existing source / boundary | Dependency |
| --- | --- | --- |
| Upload | frontend/src/reader.jsx, batch.jsx -> backend/urls.py -> backend/documents.py | Authentication/CSRF, PDF header, 30 MB limit, ownership and queue admission |
| Durable job | documents.py POST transaction | Original PDF, queued JSON, SHA-256 and audit saved before private worker notification |
| Discovery / claim | ocr/ocr-worker.mjs scanQueue/runSlot/processDocument; ocr/document-store.mjs | Single PostgreSQL advisory lease; load originals; optimistic document version |
| Render | ocr/render_pdf.py (PDFium) | All page images, deskew rotation, dimensions, embedded text; 30-page limit |
| Page OCR | read_pages.py + Tesseract.js in processDocument | Both start concurrently after rendering; separate page-ready signals already exist |
| Map fields | extract.mjs organize + accuracy.mjs extractAccurate + legacy.mjs | Page type, OCR heading anchors, detected populated fields and service rows |
| Crop / RapidOCR | verify_regions.py | Verified field bounding boxes; existing enlarged raster, coordinate transforms and original/cleaned variants |
| Third reader | OVIS_CROP events -> reader-preferences.mjs -> api-providers.mjs / ovis-ocr.mjs | Original crop saved before RapidOCR variants; existing encrypted user preference; single Ovis sidecar |
| Tesseract crops | serialConsumer in ocr-worker.mjs | Ordered FIELD_RESULT stream; same retained worker; existing segmentation retries |
| Reconcile | accuracy.mjs applyVerification | All required crop outcomes; strict three-reader comparison, never majority voting |
| Checkboxes | read_checkboxes.py -> applyCheckboxes | Existing detected layout and checkbox requests |
| Final validation | auto-verify.mjs verifyDocument | Normalized/withheld values, arithmetic/relationship checks, service rows |
| Persist | document-store.mjs save | Transaction, version check, page assets, audit; a failed save leaves durable work recoverable |
| Review / export | frontend reader.jsx; documents.py correct/export; excel/build.mjs | Ownership, versioned edits, confirmation audit, existing workbook generation |

Frontend progress uses reader.jsx and progress-polling.js. It does not need a
new page or engine-status panel. Additive backend diagnostics can describe
reader and downstream stage states without redefining overall percentages.

## Why early layout-independent crops are not safe

PDFium currently returns embedded text without positional field coordinates.
CMS-1500 08/05 and 02/12 require RapidOCR-detected patient, insured and tax
heading anchors. Populated field inclusion depends on both OCR readings.
Hospital service rows and payment-statement totals are located from OCR
tokens. Fixed rectangle tables alone do not reproduce those decisions.

Therefore choose **Option B**. Do not substitute guessed coordinates, embedded
text as a third reading, full-page AI prompts, or a new extraction model.
Maintain exact successful-path field mapping and crop preprocessing.

## Intended implementation

Add an opt-in coordinator used only when
`OCR_PARALLEL_THREE_READER_ENABLED=1` (also accept explicit true/false).
The flag defaults off and is validated at startup. Existing
`OCR_STREAM_API_VERIFICATION` behavior remains available in legacy mode.

The coordinator supervises independent page/field outcomes, safe diagnostics,
partial results and the final collection barrier. It uses existing page-ready
streaming for both local Ovis and external providers. Tesseract still completes
its page operations before using the same worker for field crops, to preserve
recognizer state and avoid segmentation-parameter races.

On reader failure, keep completed evidence and let independent available
inputs continue. Missing page alignment is a hard dependency: do not fabricate
fields from failed RapidOCR data. An unmappable failed page prevents successful
document completion even if other pages have usable evidence. Available mapped
fields still pass through the existing missing-reader comparison rules.

Keep comparison, checkbox processing, automatic validation, export and final
persistence in their current order. Never mark a document complete because one
reader reached 100%, or because an in-memory result has not yet committed.

Pin the selected architecture in the existing document JSON at claim time
(no schema migration). Preserve it on recovery and explicit retry. For the new
mode only, persist successful AI readings keyed to exact crop bytes, field
identity and reader configuration. Reuse only exact matches on recovery.
A crash between a provider response and its checkpoint can still require a
repeat request; exactly-once external API execution cannot be guaranteed.

Retain the advisory lock and existing final transaction. Internal checkpoints
must not leak through public document responses. Checkpoint persistence failure
is a job/persistence failure, not a successful or blank reader response.

Reuse bounded API concurrency and pacing. Local inference keeps its existing
limit and sidecar. Add provider-specific concurrency caps only as refinements
under the shared aggregate limiter, so providers cannot bypass a shared quota.
No unlimited HTTP retries; existing 429/503/timeout behavior is preserved.

## Validation plan

Run the complete backend and frontend test suites plus their existing checks.
Use barrier-based concurrency tests, identical-evidence verification parity,
failure injection, claim/recovery/checkpoint tests, and isolated reference-PDF
runs in legacy, prior API-streaming and new coordinator modes. Measure actual
times, accepted/withheld/incorrect values, API outcomes and CPU/RSS where
available. Keep live-provider variability separate from scheduling parity.

The normal preview remains untouched. Benchmark services use disposable
databases, synthetic PDFs and isolated ports. No performance claim precedes
measurements. A lower request-rate quota may dominate overall time.
