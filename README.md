# PDF Extractor HDM

A document-processing portal for uploading PDFs, reviewing automatically extracted information beside the original document, and exporting saved corrections to Excel, JSON or text.

**Current architecture:** React frontend, Django/Waitress backend, PostgreSQL, and a private Node.js OCR/verification/Excel worker. See [migration and verification notes](docs/REACT_DJANGO_MIGRATION.md). Run `npm run build` before starting after frontend changes. The previous container/security qualification below describes the pre-migration image; a newly built image requires fresh release qualification.

The latest local feature, security, failure-path and browser checks are recorded in [comprehensive QA](docs/COMPREHENSIVE_QA.md).

**AWS handoff status:** the previously reported container and JavaScript dependency security blockers have been remediated. Historical evidence applies to the image that was scanned. Requalify each new image. Read [security remediation and release evidence](docs/SECURITY_REMEDIATION.md) and complete the AWS staging gates before public deployment. The repository does not contain production credentials or client documents.

## AWS team: start here

- [AWS deployment runbook](docs/AWS_DEPLOYMENT.md): network, RDS, secrets, migrations, administrator initialization, deployment and rollback.
- [CloudFormation template](deploy/aws-cloudformation.json): private single-task Fargate service and HTTPS load balancer. Desired count defaults to zero until preparation is complete.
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
| `frontend/`, `public/` | React application, shared styles, and icons |
| `backend/` | Django API and authentication |
| `ocr/`, `models/` | Private Node worker, Python OCR helpers, and English model |
| `excel/` | Workbook export |
| `db/`, `deploy/` | PostgreSQL migrations and AWS configuration |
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

`node scripts/scan-image.mjs <image-tag>` scans the complete image and fails on high/critical findings or incomplete scan results. `node scripts/test-container.cjs` runs isolated Linux/PostgreSQL/TLS qualification using Docker. Set `TEST_FULL_OCR=1` to include all five synthetic PDF fixtures and real Excel exports. Set `TEST_IMAGE` to the image tag you built (the default is `pdf-extracter-hdm:aws-candidate`). It uses localhost port 4320 and disposable test containers.

Browser/infrastructure suites require an isolated `.env.qa`, QA accounts and port 4318. Optional four-page regression scripts take a local sample path through `TEST_SAMPLE_PDF`. Use the included synthetic fixtures for portable tests. Synthetic fixtures under `test/fixtures` and `demo-samples` contain generated example data. OCR fixture assertions do not guarantee perfect extraction for every possible PDF.

[Implementation tracker](docs/IMPLEMENTATION_TRACKER.md) · [Project audit](docs/PROJECT_AUDIT.md) · [Historical implementation report](docs/FINAL_IMPLEMENTATION_REPORT.md)
