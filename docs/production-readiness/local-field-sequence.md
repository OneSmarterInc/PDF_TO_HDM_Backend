# Local sequential-field trial

11 December 2026. Validated locally before publication at the user's request. Production activation requires deploying the updated backend and frontend and setting `OCR_FIELD_SEQUENCE=1` on the backend worker; publication alone does not enable this mode.

## Sequence

Supported forms use embedded PDF coordinates or the first successful OCR layout to locate populated fields without joining both full-page readers. Field verification prioritizes Patient name, Date of birth and Address. Python publishes API and Tesseract crops before RapidOCR inference. A bounded window permits up to two unpublished fields: once local OCR finishes, the next field can start while the previous API request completes. Node publishes comparisons strictly in field order, after all three readers settle. The last producer gate waits for every comparison to publish. Full-page coverage checks and disputed-field rechecks remain enabled.

Python keeps the rendered page and loaded model while waiting. It does not rerender a page or restart the OCR model for every field. Gate filenames use validated page/index integers; stale gates are removed before processing and consumed once. A missing acknowledgement times out, and document cancellation terminates the processing worker.

The browser hides pending fields and displays a background-processing banner. Each field appears after its three-reader comparison and any required full-layout reread, then permits editing and reader acceptance immediately. Saved corrections survive polling and final persistence. Whole-document export still requires completion. Checkbox detection and final document checks remain separate finishing stages.

## Local configuration

`OCR_FIELD_SEQUENCE=1` is enabled in this machine's ignored backend `.env`. Restart the local backend worker to pick it up, and serve the rebuilt frontend. New jobs use the coordinated field path. Combine it with `OCR_PAGE_FIRST=1` to share one API page transcription across the independent OCR comparisons, rereading disputed crops only. Jobs already pinned to the legacy pipeline retain their prior mode. Set the flag to `0` to restore the default Gemini page-first/provisional-display behavior.

The two-field window overlaps API waiting with the next field's local OCR. Shared provider pacing and concurrency limits still apply. No new environment variable is required. OpenCV defaults to one thread per process to limit contention; an explicit `OCR_LIMIT_OPENCV_THREADS=0` retains the opt-out.

## Validation

The original measurements below describe the earlier strictly serial trial. For the latest bounded-window measurements, see `early-field-results.md`, section "Total-time optimization".

An isolated local database/browser processed the synthetic `legacy-A-digital.pdf` fixture with real RapidOCR and Tesseract and recorded Gemini responses. No live external API call was made in this validation.

- 34 text fields completed in strict order. The recorded events confirm all three readers finished before each publication, and no following field started before that publication.
- First three fields: Patient name, Date of birth, Address.
- First completed field observed at 56.818 seconds; full result at 101.528 seconds. These are local synthetic replay timings, not live Gemini performance.
- All 45 final field values, including 11 checkboxes, match the previous crop-based fixture output.
- Against 32 reference values: 29 correct, 3 withheld, zero incorrect and zero missing. Needs review: 4. These counts do not describe the user's four-page private PDF.
- 152 backend Node tests, 5 targeted Python tests, and 11 frontend tests pass. Frontend build/lint pass. A separate browser test confirms name → DOB → address visibility, no unfinished values, no false review flags and final editing/export availability.

The scheduling change preserves existing comparison/normalization rules; it does not force reader disagreements to pass.
