# Local sequential-field trial

11 December 2026. Validated locally before publication at the user's request. Production activation requires deploying the updated backend and frontend and setting `OCR_FIELD_SEQUENCE=1` on the backend worker; publication alone does not enable this mode.

## Sequence

The initial page OCR locates the form and field coordinates. Field verification then runs in page order, prioritizing Patient name, Date of birth and Address within each page. For each field, Python publishes the API and Tesseract crops before RapidOCR inference. All three readers can work concurrently. Node waits for their results, applies the existing independent-reader comparison and publishes the field. Only then does it release Python to prepare the next field.

Python keeps the rendered page and loaded model while waiting. It does not rerender a page or restart the OCR model for every field. Gate filenames use validated page/index integers; stale gates are removed before processing and consumed once. A missing acknowledgement times out, and document cancellation terminates the processing worker.

The browser shows queued fields as “Waiting for earlier fields” and the active field as “All three readers are checking this field.” No initial single-reader value appears in these pending fields. After comparison, the value is displayed or the field is marked Needs review. Editing and exports still require document completion. Checkbox detection and final document checks remain separate finishing stages.

## Local configuration

`OCR_FIELD_SEQUENCE=1` is enabled in this machine's ignored backend `.env`. Restart the local backend worker to pick it up, and serve the rebuilt frontend. New jobs use the coordinated sequential-field path. Jobs already pinned to the legacy pipeline retain their prior mode. Set the flag to `0` to restore the default Gemini page-first/provisional-display behavior.

This trial does not change the production default. It can take longer overall because each field waits for the slowest of its three readers before the next field starts.

## Validation

An isolated local database/browser processed the synthetic `legacy-A-digital.pdf` fixture with real RapidOCR and Tesseract and recorded Gemini responses. No live external API call was made in this validation.

- 34 text fields completed in strict order. The recorded events confirm all three readers finished before each publication, and no following field started before that publication.
- First three fields: Patient name, Date of birth, Address.
- First completed field observed at 56.818 seconds; full result at 101.528 seconds. These are local synthetic replay timings, not live Gemini performance.
- All 45 final field values, including 11 checkboxes, match the previous crop-based fixture output.
- Against 32 reference values: 29 correct, 3 withheld, zero incorrect and zero missing. Needs review: 4. These counts do not describe the user's four-page private PDF.
- 152 backend Node tests, 5 targeted Python tests, and 11 frontend tests pass. Frontend build/lint pass. A separate browser test confirms name → DOB → address visibility, no unfinished values, no false review flags and final editing/export availability.

The scheduling change preserves existing comparison/normalization rules; it does not force reader disagreements to pass.
