# Progressive OCR results — local validation

11 December 2026. Implemented in the backend worker and matching React reader; not deployed to AWS by this change.

Follow-up: [the live same-PDF Gemini test](page-first-progressive-results.md) qualifies the combined page-first and progressive-display flow. Gemini is now page-first by default; the opt-in statements below describe this initial progressive-display validation.

## Behavior

- Each completed Tesseract page supplies a provisional, read-only field preview.
- RapidOCR, the API reader and close-up checks continue. Fields update when their independent readings settle.
- Pending fields show a background-verification message and are excluded from Needs review. Disagreements and unavailable readings require review once their checks finish.
- Editing and exports remain unavailable until the document completes. Failed processing retains an explicitly incomplete view.
- Compact polling includes a revision; full field snapshots are fetched only when the revision changes. Original page images are available during processing.
- Progressive display works with the existing crop verification. The separate `OCR_PAGE_FIRST` experiment remains opt-in.

## Evidence

An isolated local database and browser ran real Tesseract and RapidOCR against the existing synthetic two-page fixture. Gemini responses were replayed from that fixture, not requested from the live API. No original user document was updated.

| Measurement | Result |
| --- | ---: |
| First fields visible | 60.910 s |
| Complete result available | 136.293 s |
| Extracted fields | 89 |
| Final Needs review | 13 |
| Correct / withheld / incorrect against 64 reference fields | 53 / 11 / 0 |

The saved earlier fixture result had 51 correct, 13 withheld and zero incorrect reference values, with 15 fields needing review. Of all 89 field values, 87 are unchanged and two previously blank values are recovered with three-reader agreement. This comparison includes the earlier crop-attempt recovery fix; progressive display does not itself improve OCR accuracy.

147 backend tests and 11 frontend tests pass. Frontend build and lint pass. Browser checks confirm pending-field messaging, exclusion from Needs review, disabled editing/export during processing, automatic transition to completion, and control re-enablement. Local QA artifacts are under `tmp/progressive-results-qa`; the standalone synthetic UI transition test is `test/progressive-reader-browser.mjs` in the frontend repository.

This measures time-to-first-results, not a reduction of verification compute time or production Gemini latency. The four-page private sample has not been rerun with progressive display enabled. Deploy both repositories and restart the worker to enable the new behavior in a running environment.
