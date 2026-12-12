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
- Run one coordinator per database. Its advisory lease protects durable recovery, and each parallel slot owns its Tesseract instance. With multiple slots, OpenCV helpers use one native thread. `OCR_NEURAL_THREADS` sets the ONNX thread count per process (range 1–4), with a parallel default derived from available CPUs and the number of OCR slots. `OCR_FIELD_PROCESSES` controls nested page verification (1 or 2). The default is 1. `OCR_RAPID_MAX_PROCESSES` bounds resident RapidOCR processes globally (default 1), including page and crop work across document slots. See [AWS recovery and memory limits](aws-recovery-memory.md) before changing memory-related settings. Benchmark single-document processing time and upload-to-ready time with simultaneous mixed PDFs on the target host before raising concurrency. A longer queue increases accepted backlog, while additional CPU and memory determine how many jobs can run without slowing one another.
- For an isolated local comparison, build the app, stop the idle QA portal, and run `node scripts/test-parallel-ocr.cjs` from the repository root. The script uses only the local QA database guarded by `.env.qa`, compares one-worker extraction with two concurrent members submitting two PDFs each, checks result isolation, and cleans up the generated uploads and test access.
- Configure service monitoring, `/healthz`, database backups, restore rehearsals, disk-space alerts and dependency patching. Keep logs and private credentials restricted. Audit history has no normal mutation endpoint; superusers still require operational controls and external archival for stronger tamper resistance.

## Per-account OCR API keys

Run migrations 006 and 007 before deploying the backend. Set `OCR_USER_API_KEY_SECRET` to a persistent 32-byte hex secret in Secrets Manager for ECS. Users enter their own provider key on the upload page. The backend stores it encrypted and respects the user's selected provider. Preserve the encryption secret across restarts. Changing it or a provider model requires users to reconnect.

The upload page lets users select a provider and connect a key. Connect sends a small text request to validate credentials and account access. Only successful checks save the encrypted key. Disabling a personal key selects the configured default provider, if available. Reader selection happens when each document starts processing. Already-running jobs retain their reader.

Default models are `gpt-4.1-mini`, `claude-sonnet-4-5`, and `gemini-3.5-flash-lite`. Operators can override them with `OCR_OPENAI_MODEL`, `OCR_CLAUDE_MODEL`, and `OCR_GEMINI_MODEL`. User input cannot override provider endpoints. Keys are never returned to the browser or saved to browser storage. A successful connection check does not guarantee future quota or document-processing success.

Provider protocols: [OpenAI vision](https://developers.openai.com/api/docs/guides/images-vision), [Claude vision](https://platform.claude.com/docs/en/build-with-claude/vision), [Gemini image understanding](https://ai.google.dev/gemini-api/docs/image-understanding).

Use providers approved for the workspace's document data. The portal's health endpoint checks the API, database, and worker independently of provider quota and credentials.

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
## Production API field verification

Production uses RapidOCR and Tesseract for page and crop recognition. Gemini, Claude or OpenAI supplies the third field reading. The AWS task has one application container and requires outbound HTTPS to the configured provider endpoints. Gemini receives a page image with stable field IDs, labels and bounding boxes, followed by close-up images only for unresolved fields. Other providers retain crop-only verification unless explicitly enabled. OCR answers and reference values are not included in the API prompts. A rejected, unavailable or conflicting reading remains subject to Needs review.

For a server-wide reader, set `OcrDefaultProvider` to `gemini`, `claude` or `openai` and add `OCR_AI_API_KEY` to the runtime Secrets Manager JSON before updating the stack. Outside CloudFormation, set `OCR_AI_PROVIDER` and `OCR_AI_API_KEY` in the server environment. Give the OCR worker and Django the same settings. With `OcrDefaultProvider=none`, users connect their own key from the portal before uploading. A connected personal key takes precedence over the default. Preserve `OCR_USER_API_KEY_SECRET`, the existing 32-byte hex key that encrypts personal credentials. Changing a provider model can require users to reconnect their stored key. Remove `OvisImageUri` from the stack parameter file when moving an existing deployment to this template.

API verification starts when the first page has mapped field crops, while the remaining pages continue OCR. The task defaults to two requests in flight across its worker. Set `OcrApiConcurrency` and, if the account requires a start-rate limit, `OcrApiMinIntervalMs` from provider quota. Tune concurrency with accepted responses and review counts alongside latency. A rate-limited run can finish sooner because it produced fewer readings.

Gemini page-first verification is enabled by default for both personal keys and the server-wide reader. Tesseract results appear as provisional fields before RapidOCR or Gemini finishes. All three valid independent readings must agree before a nonempty field skips close-up verification; empty or unresolved fields still receive close-ups. Missing page API readings remain flagged instead of causing a burst of failing crop calls. Set `OCR_PAGE_FIRST=0` in the worker environment and restart to restore crop-only verification. `OCR_PAGE_FIRST=1` also opts Claude/OpenAI into page-first extraction; validate those providers separately. The shared request queue reserves capacity for a page request alongside crop requests, without increasing provider concurrency.

Gemini starts are spaced 4,500 milliseconds apart by default across the worker. Tune `OcrGeminiMinIntervalMs` (locally `OCR_GEMINI_MIN_INTERVAL_MS`) against the Google AI Studio limits for the active project. The worker retries transient `429` and `503` responses up to twice, observes provider retry delays within a 60-second budget per backoff, and stops dispatching for the affected document if the provider reports a daily quota, a longer delay, or repeated failures. Fields with unavailable evidence remain in review.

Set `OcrProfile=1` on staging to collect `OCR_PROFILE_UPLOAD` and `OCR_PROFILE_JOB` records. Compare fresh copies of the same synthetic PDFs at the same task size and quota. Record time from upload to ready, queue wait, provider request time and errors, and compare field values, evidence and review decisions against annotated fixtures.

For a basic Linux regression, set `TEST_IMAGE` and run `node scripts/test-container.cjs`. The default provider replay stays inside the test. To qualify live extraction on synthetic documents, also supply `TEST_OCR_API_KEY` and `TEST_OCR_PROVIDER` and set `TEST_FULL_OCR=1`.
