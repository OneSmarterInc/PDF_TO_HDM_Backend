# Setup and deployment

## Runtime and local access

Node.js 24+, Python 3.12, PostgreSQL 18 (or a compatible maintained PostgreSQL service), approximately 4 GB available RAM for one OCR worker, and protected disk space for temporary rendering and PostgreSQL assets. React is compiled with Vite. Django/Waitress serves public HTTP and a private Node.js worker performs OCR, verification and Excel export. Rebuild and requalify the migrated image before deployment.

1. Run `npm ci` in the project directory.
2. Create `.venv` with Python 3.12; install `requirements.txt`. Set `PYTHON_PATH` if the interpreter is elsewhere. The installed RapidOCR package includes its local models; `models/eng.traineddata` is packaged for Tesseract.
3. Create a dedicated PostgreSQL database and the `clarity_owner` migration and `clarity_app` runtime roles. For this Windows machine, the isolated cluster already exists at `.local-postgres`, port 55432. Do not rerun setup against existing data.
4. Configure runtime `.env` from `.env.example`. Keep the migration URL in a separate ignored `.env.migration` or deployment secret; the web service needs only DATABASE_URL. Use independently generated runtime and owner credentials.
5. Run `npm run db:migrate` with migration credentials. Migrations are transactional and checksum checked. Exact-file local reviews are imported only by the migration command.
6. Initialize the first administrator using `BOOTSTRAP_USERNAME` and `BOOTSTRAP_PASSWORD` from a secure operator environment, then `npm run admin:init`. The command refuses to replace an existing admin. Remove the bootstrap password from runtime configuration after initialization. First login must change it.
7. Account creation and reset return a unique temporary password once to the authenticated administrator. Share it through an approved secure channel. On upgrades, retain the old `TEMPORARY_PASSWORD` as an optional legacy denial setting until all pending accounts issued that password have been reset. Existing personal passwords are preserved.
8. Run `npm run build`, then `npm start` and open the configured APP_ORIGIN. `python run_portal.py` starts Django directly and supervises the private OCR worker; `npm start` is a compatibility launcher. On this machine `start.cmd` starts the existing isolated database if necessary, then the portal at http://127.0.0.1:4317. Initial credentials are in the protected local `.local-credentials.txt`; never commit or publish it.

## Production package

Run `npm run lint`, `npm run typecheck`, `npm test`, the Python suite and the relevant infrastructure suites. For distribution, build an allowlisted package in a new directory with `npm run build -- --release-dir=<new-directory>`. Choose an existing parent inside the repository outside its source folders, such as `tmp`. Verify the package's file list and SHA-256 manifest. The default local build updates `dist` and can retain old runtime or workspace files, so keep it local. Install `npm ci --omit=dev` in the release directory, create its Python environment and install `requirements.txt`. Run migrations and bootstrap separately using operator credentials. Run `node server.mjs` under your service manager with a dedicated OS account and automatic restart.

Excel generation uses project-installed ExcelJS and the same existing worksheet data. The old optional developer raster-preview command is retained in `excel/build-artifact.mjs`; it is not needed by the production server and requires the original optional artifact runtime if explicitly invoked.

## Required deployment configuration

- Set NODE_ENV=production and APP_ORIGIN to the exact public `https://` origin, without a trailing path. Startup rejects an HTTP production origin. Cookies use Secure, HttpOnly, SameSite=Strict and a __Host- prefix. Sessions expire after eight hours or 30 minutes idle.
- Terminate TLS at a maintained reverse proxy; the application binds to loopback by default; HOST=0.0.0.0 is used in the private container. Forward only through the trusted proxy and restrict host access. Example Nginx location: `proxy_pass http://127.0.0.1:4317; proxy_set_header Host $host; proxy_set_header X-Forwarded-For $remote_addr; client_max_body_size 30m; proxy_read_timeout 130s;`. Set TRUST_PROXY=loopback only when the loopback proxy overwrites X-Forwarded-For with a single verified client IP. Otherwise leave it unset; forwarded client input is ignored.
- Require verified database TLS for remote PostgreSQL connections. Do not disable certificate validation. Keep database ports private, use encrypted volumes/backups and restrict runtime filesystem access. Runtime credentials have no schema-changing privileges or audit update/delete privileges.
- Documents stay available until the owner deletes them. Deletion removes document records and assets; account and audit history remain. Plan database storage growth before production. Backups have an independent retention policy. PostgreSQL deletion is not a claim of forensic secure erasure.
- `OCR_JOB_CONCURRENCY` sets the number of independently running OCR jobs (default 1, range 1–8). Jobs for users with fewer active jobs start first, ties rotate across users, and each user's PDFs start in arrival order. Free slots can serve the same user when nobody else is waiting. Jobs already running use their slot until completion or cancellation.
- `MAX_QUEUED_DOCUMENTS` and `MAX_PENDING_DOCUMENTS_PER_USER` cap queued plus running documents (defaults 60 globally and 20 per user, range 1–100). The browser retries bulk submission when capacity is temporarily full. Accepted documents persist in PostgreSQL until processing can start or resume.
- Run one coordinator per database. Its advisory lease protects durable recovery, and each parallel slot owns its Tesseract instance. With multiple slots, OpenCV helpers use one native thread. `OCR_NEURAL_THREADS` sets the ONNX thread count per process (range 1–4), with a parallel default derived from available CPUs and the number of OCR slots. `OCR_FIELD_PROCESSES` controls nested page verification (1 or 2). The default is 1 with multiple OCR slots and 2 with one slot. Benchmark single-document processing time and upload-to-ready time with simultaneous mixed PDFs on the target host before raising concurrency. A longer queue increases accepted backlog, while additional CPU and memory determine how many jobs can run without slowing one another.
- For an isolated local comparison, build the app, stop the idle QA portal, and run `node scripts/test-parallel-ocr.cjs` from the repository root. The script uses only the local QA database guarded by `.env.qa`, compares one-worker extraction with two concurrent members submitting two PDFs each, checks result isolation, and cleans up the generated uploads and test access.
- Configure service monitoring, `/healthz`, database backups, restore rehearsals, disk-space alerts and dependency patching. Keep logs and private credentials restricted. Audit history has no normal mutation endpoint; superusers still require operational controls and external archival for stronger tamper resistance.

## Per-account OCR API keys

Run migrations 006 and 007 before deploying the backend. Set `OCR_USER_API_KEY_SECRET` to a persistent 32-byte hex secret (Secrets Manager in ECS). Keep `OCR_OVIS_ORIGIN` configured and the deployment-wide `OCR_AI_API_KEY` unset. Users enter their own provider key in the upload page; no user API key goes in the backend environment. Preserve the encryption secret across restarts. Changing it or a provider model requires users to reconnect.

The upload page has a toggle, provider selector (OpenAI, Claude, Gemini), password field and Connect button. Connect sends a small text request to the selected model to validate credentials and account access; provider charges may apply. Only successful checks save the encrypted key. Failed checks preserve the prior settings. Disabling saves immediately and selects the server model. The server sends PDF field crops through the provider's native API. RapidOCR and Tesseract stay local. Reader selection happens when each document starts processing; already-running jobs retain their reader.

Default models are `gpt-4.1-mini`, `claude-sonnet-4-5`, and `gemini-3.5-flash-lite`. Operators can override them with `OCR_OPENAI_MODEL`, `OCR_CLAUDE_MODEL`, and `OCR_GEMINI_MODEL`. User input cannot override provider endpoints. Keys are never returned to the browser or saved to browser storage. A successful connection check does not guarantee future quota or document-processing success.

Provider protocols: [OpenAI vision](https://developers.openai.com/api/docs/guides/images-vision), [Claude vision](https://platform.claude.com/docs/en/build-with-claude/vision), [Gemini image understanding](https://ai.google.dev/gemini-api/docs/image-understanding).

The external reader reduces local model inference for opted-in documents. The local model remains loaded to serve other accounts and pass readiness checks. Provider failures flag affected fields for review. Approve the provider for the workspace's document data before enabling the feature.

## Verification commands

`npm test` runs only self-contained unit/workbook tests. `npm run typecheck` checks the new database/security/admin/audit/document-store modules with TypeScript's JavaScript checker; legacy/browser code is linted and tested rather than advertised as fully typed.

Infrastructure/browser scripts use a separate `.env.qa`, port 4318 and their own real PostgreSQL test database. Never point QA scripts at the live database. Prepare an empty QA database with the same migrations, then run scripts/test-auth.mjs, test-users.mjs, test-audit.mjs, test-document-store.mjs, test-reader-browser.cjs, test-isolation.mjs, test-ui.cjs, test-security.mjs, test-xss.cjs and test-cancel-browser.cjs in order. Playwright is a development dependency; tests currently launch installed Edge. `scripts/validate-synthetic.mjs` requires TEST_URL and TEST_AUTH_FILE for authenticated regression. Tests create real isolated QA accounts and records; they are not production mock data.

For existing browser harnesses, serve the dedicated frontend on port 4318 with Vite's `API_PROXY_TARGET` set to the QA backend on a different loopback port. Match the backend's `APP_ORIGIN` to the frontend's browser origin. Requests to port 4318, including API-only QA scripts, can pass through that same proxy. Run `scripts/test-security.mjs` through the deployed Nginx frontend and API route because it asserts production frontend headers and the 404 behavior for retired routes.

## Rollback and recovery

Back up the database before a deployment. Keep the prior release and matching configuration. Apply additive migrations; do not edit historical migrations or blindly roll schema backward. Restore into a new database and verify counts/assets before switching the connection. See DATABASE_DESIGN.md. No existing databases are deleted by setup, migrations or restore testing. Old local anonymous sessions cannot be assigned safely to arbitrary new accounts; source review files and original exported artifacts remain preserved.

## Honest release boundary

Local QA is not an external penetration test, compliance certification, public TLS deployment or large-concurrency benchmark. No cloud host, domain or production credentials were supplied, so no external deployment is claimed. Configure and validate those deployment controls before exposing real documents to an organization. OCR accuracy remains limited to supported layouts and evidence; passing automatic checks is not a guarantee or a coverage/payment decision.

## Password policy update (2026-10-31)

Personal passwords still accept 6–128 characters and reject common or username-derived values. First-login/reset password changes, Argon2id and session controls remain enforced. Review longer minimums, expiry and MFA before production rollout.
## OvisOCR3 field verification

Run OvisOCR3 on the same host or task network namespace as the OCR worker. A local llama.cpp server needs both the [OvisOCR3 GGUF weights and the matching vision projector](https://huggingface.co/michalland/OvisOCR3-GGUF). Start it with:

```console
llama-server --model OvisOCR3-Q8_0.gguf --mmproj mmproj-OvisOCR3-F16.gguf --alias ovisocr3 --host 127.0.0.1 --port 8085 --ctx-size 4096 --parallel 1 --cache-ram 0 --reasoning off --no-webui --cors-origins localhost
```

Set `OCR_OVIS_ORIGIN=http://127.0.0.1:8085` in the portal environment and restart the worker. The initial page OCR locates the structured fields. As each original image crop becomes available, the worker sends it to OvisOCR3 while RapidOCR and Tesseract continue the field close-ups. The worker waits for all three readings before comparing them. Disputed, invalid, or unavailable readings go to Needs review. The portal stores and displays each reading for review. Instructions, unstructured page text, and checkbox detection use their existing paths. Existing saved exact-PDF reviews are reused by the existing workflow. Use **Process a new copy** for a fresh comparison.

OvisOCR3 receives each complete field crop scaled proportionally to fit within 640 × 128 pixels. Use `--cache-ram 0` to disable the server's RAM cache for previously processed prompts. The live model and slot-local inference state stay initialized. A local Ovis request has a 60-second deadline from dispatch. An expired or incomplete response still sends the field to Needs review.

### API key alternative

Set these in the server environment or the portal's private `.env`, then restart the portal:

```dotenv
OCR_AI_API_KEY=<bearer-token>
OCR_AI_ENDPOINT=https://ocr-ai.company.example/v1/chat/completions
OCR_AI_MODEL=<vision-model-id>
```

The endpoint must support [Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create) with base64 PNG image input, strict JSON schema output, and `max_completion_tokens`. Use an endpoint approved for claim field images within the company environment. The worker sends the crop image and its field label.

A nonblank key selects the API as the third reader. A blank or unset key selects local OvisOCR3 when `OCR_OVIS_ORIGIN` is configured. With neither configured, the portal uses its existing RapidOCR and Tesseract workflow. An API error counts as an unavailable reading and flags the affected field for review. To switch back to the local reader, clear the key and restart with `OCR_OVIS_ORIGIN` set.

With the model running, the isolated QA benchmark `node scripts/test-parallel-ocr.cjs --ovis` runs the synthetic digital and scanned claim fixtures with and without the model. Add `--ovis-only` to retest only the model-enabled path and write `tmp/ovis-ocr-overlap-timing.json`. The report includes the time OvisOCR3 spends reading alongside library OCR and the time the worker waits for the model after both libraries finish.

`OCR_OVIS_MODE=single` uses one request per field and is mandatory in production. Nonproduction experiments may select `independent` explicitly. The previous `engine` name is an alias for `independent`. The worker rejects `composite`. Requests wait before reading crop bytes and before their HTTP deadlines start. For the two-PDF comparison, start a fresh model server before each mode with `--parallel 2 --ctx-size 8192 --cont-batching --cache-ram 0` and run `node scripts/test-parallel-ocr.cjs --ovis --ovis-matrix --ovis-mode=<mode> --report=tmp/ovis-<mode>.json`. On Windows, set `OVIS_BENCH_SERVER_PID` to the model server process ID to include its working set in the sample.
