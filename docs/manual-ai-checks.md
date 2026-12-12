# Optional per-field AI checks

Deploy both frontend and backend. No database migration is required. Normal uploads now always use Tesseract + RapidOCR, including accounts with
legacy enabled API preferences. The upload screen has no API toggle. Clicking
Check with AI never enables API processing globally or automatically changes a
field's value, review state or saved edits. Use this reading puts the result
into the normal editor; the user reviews and saves it.

For the Server model option, configure this **backend/worker** environment value:

```
OCR_MANUAL_OVIS_ORIGIN=http://127.0.0.1:8085
```

An existing `OCR_OVIS_ORIGIN` is also accepted as a fallback. Origins must be
loopback HTTP addresses. Ovis must be reachable in the same network namespace.
Use the on-demand Ovis container deployment described in `ovis-on-demand.md`.
This explicitly enables manual local checks in production without enabling
Ovis in the normal document pipeline. Without a configured origin, the server
model option is unavailable. Health checks do not load the model.

OpenAI, Claude and Gemini use the existing `OCR_OPENAI_MODEL`, `OCR_CLAUDE_MODEL`
and `OCR_GEMINI_MODEL` settings. The user enters and validates a key in the
dialog. The validated key is encrypted with AES-256-GCM in the existing
`user_ocr_preferences` table, scoped to that user, with automatic API processing
disabled. One provider/key is saved per user; connecting another replaces it.
The same account can reuse it across documents, logins, browser reloads and
worker restarts. Another account cannot read or use it. The key is never returned
to the browser. Disconnect API removes it (already running checks can finish).

Configure the existing `OCR_USER_API_KEY_SECRET` as a persistent 64-character
hex secret (32 bytes) on the backend/worker. Preserve its current value across
deployments; changing it makes old keys unreadable. No additional database
migration is required when the existing 006/007 preference migrations are applied.
Missing secure storage disables API connection saving, never ordinary OCR uploads. A small provider request
validates model access and quota; a successful check cannot guarantee future
quota. Provider billing applies.

Manual checks have a separate queue: one active check, at most eight pending
checks globally and three per user. Multiple clicks on an unfinished field
reuse the same check. Capacity is reserved before asynchronous preparation.
Cancellation aborts only that AI check. The document's OCR controllers, slots,
models and consensus decisions are untouched. Local inference is still a CPU
and memory workload: provision sufficient RAM for Ovis plus concurrent OCR.
Queue isolation alone cannot prevent a host or task OOM.

The backend obtains the field and its source box from the owned document,
rejects unfinished fields or invalid geometry, and crops the saved page image
without resizing its pixels. The client cannot submit its own image, box or
owner ID. Only the selected crop is sent to an API. Results are suggestions,
not a third automatic consensus vote. Blank/unreadable/provider failures remain
distinct and never silently confirm a value.

Checks/results are kept in worker memory for up to one hour. They are not an
audit history. A worker restart loses pending checks and results, but preserves saved keys; polling reports
that the check expired or the service restarted. Reloading/closing the page
does not save the displayed AI suggestion; save an accepted value through the
normal editor. No automatic resubmission occurs after a restart.

Validation covers queue bounds, duplicate clicks, owner isolation, cancellation,
saved-key restoration, disconnection, provider rejection, pixel-preserving crops, and the UI
continuing to receive OCR fields during AI work. Real API/model inference and
AWS memory consumption require validation with the configured deployment.
