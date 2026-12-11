# PDF Extractor HDM

A document-processing portal for uploading PDFs, reviewing automatically extracted information beside the original document, and exporting saved corrections to Excel, JSON or text.

This repository owns the Django/Waitress API, PostgreSQL migrations, and the private Node.js OCR and export worker. In production, RapidOCR and Tesseract run on the worker and an API provider supplies the third reading. The [React frontend](https://github.com/OneSmarterInc/PDF_TO_HDM_Frontend) builds and deploys separately.

The latest local feature, security, failure-path and browser checks are recorded in [comprehensive QA](docs/COMPREHENSIVE_QA.md).

The reader now exposes provisional Tesseract fields as each page finishes, while RapidOCR, the API reader and close-up verification continue. Progress responses include a `previewRevision`; the frontend fetches a new field snapshot only when that revision changes. Pending fields are distinct from Needs review. Page previews are stored before OCR completes, and the original PDF remains available. Early results are read-only; editing and exports still require a completed document. A worker restart may temporarily remove the provisional view until extraction resumes.

Gemini uses page-first API comparison by default: one initial page extraction, then close-up rereads only for unresolved fields. Tesseract previews remain immediate and provisional. Set `OCR_PAGE_FIRST=0` to use the previous crop-only path, or `OCR_PAGE_FIRST=1` to opt other API providers into page-first verification. Neither mode relaxes the independent-reading requirement. See the [live same-PDF validation](docs/production-readiness/page-first-progressive-results.md) for timings, review counts and accuracy limits.

Local sequential-field trial: set `OCR_FIELD_SEQUENCE=1` and restart the worker. New jobs locate the page fields, then check Patient name, Date of birth, Address and the remaining fields in order. RapidOCR, Tesseract and the connected API reader run concurrently on the current field; its comparison is published before the next field starts. Unfinished values are hidden, and genuine disagreements remain in Needs review. This mode overrides page-first extraction and provisional Tesseract display, requires an API reader, and reuses the loaded OCR model and rendered page between fields. It is disabled unless explicitly configured. See [local validation](docs/production-readiness/local-field-sequence.md).

**AWS handoff status:** the previously reported container and JavaScript dependency security blockers have been remediated. Historical evidence applies to the image that was scanned. Requalify each new image. Read [security remediation and release evidence](docs/SECURITY_REMEDIATION.md) and complete the AWS staging gates before public deployment. The repository does not contain production credentials or client documents.

## AWS team: start here

Page-text OCR now has a 20-minute baseline: `OCR_PAGE_TIMEOUT_SECONDS=1200`. The effective timeout is the larger of this baseline and 90 seconds per OCR page, preserving the existing allowance for large PDFs. The setting accepts 1–3600 seconds, requires an updated backend image, and takes effect after worker restart. This changes the RapidOCR page-reading subprocess deadline; it does not change field verification, AI-provider, rendering, or load-balancer timeouts. It gives slow processing more time, but does not resolve resource exhaustion or a stalled engine.

PDF rendering has a 300-second timeout by default. Set `OCR_PDF_RENDER_TIMEOUT_SECONDS=300` in the backend task environment to make it explicit (valid range: 1–3600 seconds). This applies only to `render_pdf.py`; other OCR stages and load-balancer timeouts are separate. Rebuild and deploy the updated backend image to receive this setting, and restart the worker after later environment changes. Retry the affected PDF and check the stage-specific logs to verify whether the additional rendering time resolves the failure.

- [CloudFormation template](deploy/aws-cloudformation.json): private single-task Fargate service and HTTPS load balancer. Desired count defaults to zero until preparation is complete.
- [Production API field verification](docs/DEPLOYMENT.md#production-api-field-verification): provider credentials, outbound HTTPS and concurrency settings.
- [Database design](docs/DATABASE_DESIGN.md): schemas, roles, migration and backup procedures.
- [General setup](docs/DEPLOYMENT.md): runtime configuration and local operation.

Build the Linux candidate from the repository root:

```sh
docker build --platform linux/amd64 -t pdf-extractor-hdm:staging .
```

The English OCR model is included for reproducible offline processing. Dependencies are installed during image build. No secrets are baked into the image; supply them through your deployment environment/Secrets Manager. Keep exactly one OCR application instance per database. Run the image security and functional qualification gates on each release build; AWS account-specific staging acceptance is still required before public production.

## Repository layout

| Folder | Contents |
| --- | --- |
| `backend/` | Django API and authentication |
| `ocr/`, `models/` | Private Node worker, Python OCR helpers, and English model |
| `excel/` | Workbook export |
| `db/`, `deploy/` | PostgreSQL migrations and AWS configuration |
| `deploy/ovis/` | Historical local OCR benchmark assets |
| `scripts/`, `test/`, `docs/` | Setup, verification, synthetic fixtures, and project guides |

## Local setup

Use Node.js 24+, Python 3.12 and a dedicated PostgreSQL database. Install JavaScript dependencies with `npm ci`; create a Python virtual environment and install `requirements.txt`. Configure `.env` from `.env.example` and a private `.env.migration` using the migration settings documented in that template. Provision distinct migration/runtime database roles, run `npm run db:migrate`, then initialize the first administrator with `npm run admin:init` and operator-provided bootstrap credentials. See the deployment guide for complete instructions. Run `npm start` after configuration.

`start.cmd` is a convenience launcher for the existing Windows development setup; a fresh clone does not include its local database, accounts or credentials. Never commit real environment files or database dumps.

See the [production readiness report](docs/PROJECT_PRODUCTION_READINESS_REPORT.md) for the current route inventory, audit findings and verification record, and the [presentation checklist](docs/PRESENTATION_CHECKLIST.md) for the local demo.

## Features

- PDF preview and confirmation before processing; progress, cancellation and replacement uploads.
- Local OCR, checkbox reading, automatic verification and review of unclear fields.
- Original PDF beside editable forms; individual pencil controls, Edit all, save/discard and search.
- Saved corrections exported to readable Excel, JSON or text; originals and results kept until the owner deletes them.
- Administrator and user authentication, mandatory first-login password change, role and document ownership enforcement.
- User management, searchable/paginated activity history and portal-owned confirmation dialogs.
- Durable queue and restart recovery. A configurable OCR pool schedules documents fairly across users.

## Verification

```sh
npm test
npm run lint
npm run typecheck
npm run build
python -m unittest discover -s test -p 'test_*.py'
```

`node scripts/scan-image.mjs <image-tag>` scans an image and fails on high or critical findings or incomplete scan results. `node scripts/test-container.cjs` exercises Linux, PostgreSQL TLS and production API OCR using Docker and a replayed provider by default. Set `TEST_IMAGE` to the local API image. For a live-provider run with all five synthetic PDFs, configure an approved test provider and set `TEST_FULL_OCR=1`. [Container test setup](docs/DEPLOYMENT.md#production-api-field-verification)

Browser/infrastructure suites require an isolated `.env.qa`, QA accounts and port 4318. Optional four-page regression scripts take a local sample path through `TEST_SAMPLE_PDF`. Use the included synthetic fixtures for portable tests. Synthetic fixtures under `test/fixtures` and `demo-samples` contain generated example data. OCR fixture assertions do not guarantee perfect extraction for every possible PDF.

[Implementation tracker](docs/IMPLEMENTATION_TRACKER.md) · [Project audit](docs/PROJECT_AUDIT.md) · [Historical implementation report](docs/FINAL_IMPLEMENTATION_REPORT.md)
