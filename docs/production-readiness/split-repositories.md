# Separated Claims PDF Reader deployments

| Responsibility | Repository | Output |
| --- | --- | --- |
| Django API, authentication, documents, OCR worker, result verification, PostgreSQL migrations, Ovis sidecar and shared AWS ingress | [PDF_TO_HDM_Backend](https://github.com/OneSmarterInc/PDF_TO_HDM_Backend) | Portal image, Ovis image and backend CloudFormation stack |
| React workspace, static assets, browser API client and frontend ECS service | [PDF_TO_HDM_Frontend](https://github.com/OneSmarterInc/PDF_TO_HDM_Frontend) | Static SPA image and frontend CloudFormation stack |

## Build and configuration

Install Node 24+, Python 3.12 and each checkout's dependencies. In backend run `npm ci`, `python -m pip install -r requirements.txt`, `npm test`, `npm run lint`, `npm run typecheck`, `python -m unittest discover -s test -p 'test_*.py'` and `npm run build`. Django's isolated `python manage.py test backend.tests` needs a syntactically valid local PostgreSQL URI in `DATABASE_URL`. The `SimpleTestCase` contracts do not connect to it. Use the disposable database configuration for integration tests.

Build the backend independently with `docker build --platform linux/amd64 -t pdf-to-hdm-backend .`. The server exposes the API and `/healthz`. The browser-facing `APP_ORIGIN` is the canonical frontend HTTPS origin. Configure `DATABASE_URL` with verified TLS, and give each operator job its dedicated migration or bootstrap credentials. `OCR_OVIS_ORIGIN` points to the sidecar on loopback. Strict three-reader mode is automatic in production, and `OCR_REQUIRE_OVIS=1` enables it locally. The worker uses `single` in production, permits `independent` as a nonproduction experiment, and rejects `composite` at startup. Strict processing bypasses old exact-file saved reviews for a fresh OCR reading. The existing checkbox detector handles visual marks separately. [AWS deployment handover](aws-deployment-handover.md)

Build the Ovis image with `docker build --platform linux/amd64 -t pdf-to-hdm-ovis deploy/ovis` after staging the pinned Linux x86_64 llama.cpp `llama-server` and shared libraries in `deploy/ovis/artifacts/bin/`, with the pinned weights and projector under `deploy/ovis/artifacts/`. The Dockerfile checks both GGUF SHA-256 sums. Keep these private local artifacts out of Git. The sidecar fixes `--cache-ram 0`, the `ovisocr3` model alias and port 8085 on loopback. The API's readiness requires PostgreSQL, the worker, successful model health and the expected model alias. In-flight model errors retain NEED REVIEW behavior.

In the frontend checkout run `npm ci`, `npm test`, `npm run lint`, `npm run typecheck` and `npm run build`. Build its Linux image from that checkout. Use `VITE_API_BASE_URL=/api` for shared HTTPS ingress. For optional direct HTTPS, configure the corresponding `API_ORIGIN` and exact comma-separated `FRONTEND_ALLOWED_ORIGINS` on the backend. Keep the API and frontend on the same site for the Strict cookie. Preflight accepts only the permitted methods and headers, and write requests still need the session, CSRF token and approved Origin.

## Deployment order and rollback

1. Validate and publish the backend, Ovis and frontend images by digest. Prepare private networking, the shared public HTTPS origin and the separate staging RDS database. Run migrations and bootstrap through the existing dedicated operator jobs.
2. Apply the backend stack with `ImageUri` and `OvisImageUri`. It owns the shared listener, API rule priority 10, API target group and the portal/Ovis task. A backend target is healthy only when the required model is available. Keep one active coordinator per database.
3. Provide the backend stack's `ClusterArn`, `HttpsListenerArn` and `AlbSecurityGroupId` to the frontend stack, along with the same VPC and private subnets. The frontend listener rule at priority 100 serves the rest of the public site. Its `/healthz` checks the UI target independently.
4. Run the frontend integration suite through the actual public route, and validate the backend readiness failure path independently. Run Linux resource/retention and RDS recovery rehearsals before production.

Keep a previous compatible UI digest and a previous compatible **backend/Ovis pair**. Roll back the UI independently when its API contract still matches. For OCR or backend rollback, replace the paired images using the approved task definition and preserve the PostgreSQL queue. If only an older two-reader deployment is available, hold admissions for recovery. The backend team owns API and reader compatibility and migrations. The frontend team owns browser behavior and its image. AWS owns ingress, task definitions, health checks, alarms and rollout. Database owners verify backups and recovery.

## Local validation

| Area | Executed result |
| --- | --- |
| Frontend | Clean dependency install, 5 tests, ESLint, focused API-resolver type check and standalone Vite build passed. The Linux Nginx image served `/healthz` and the SPA login route. |
| Backend | Clean Node and Python dependency installs, 71 backend Node tests, 20 Django tests, 10 Python OCR tests, ESLint, type check and a fresh 50-file backend release passed. The three date-format regressions moved with the frontend and passed in its suite. |
| Linux image builds | Standalone AMD64 builds succeeded for frontend `db0f6ac61d9c`, backend `9331a3a3cc52` and Ovis `539070cd834d`. These are local image IDs. Release CI must publish and record the ECR digests. |
| Local Ovis | Linux AMD64 image verified both GGUF SHA-256 sums. The read-only container exposed the approved alias, passed model health and ran with `--cache-ram 0`. |
| Infrastructure source | Both CloudFormation templates passed `cfn-lint` 1.62.0. Account-specific change sets, networking and IAM require AWS staging validation. |
| Packaged integration | Built Vite output and the packaged backend were tested with a new PostgreSQL database, real local Ovis and two disposable accounts. One single upload and two bulk uploads completed. All 24 detected text fields carried the three named reader records and obeyed agreement or attention rules. Login, progress polling, invalid-upload rejection, previews, original PDF, XLSX and account isolation passed. The permitted CORS preflight returned 204 and an unapproved origin returned 403. Stopping Ovis made backend readiness return 503. |
| Linux container qualification | The isolated Docker bridge could not resolve the disposable PostgreSQL hostname. A loopback adaptation of the harness passed verified PostgreSQL TLS, repeat migration, administrator bootstrap, rejection of the wrong TLS hostname, non-root read-only startup, API-only routing, production HSTS, Secure host cookies and forced password change. The synthetic legacy form completed with three reader records on every detected text field. A manual field correction appeared in the generated Excel workbook. A clean SIGTERM and restart resumed interrupted OCR, preserved the original completed edit and session, and logout revoked the session. |
| Historical parity and fault injection | See the [uninterrupted benchmark](uninterrupted-parity-benchmark.md) and [AWS audit](aws-deployment-audit.md) for the earlier Windows 36-PDF parity and recovery evidence. The split integration is a separate three-PDF regression. |

The Linux retry probed the API on a temporary override port. The image's built-in health check uses the default port 4317, which the AWS template retains. The Linux retry used the default single-fixture scenario. The full five-fixture option, current image scans, ECR publication, shared ALB route, and managed RDS and ECS recovery remain staging gates. Use synthetic documents until the release owners approve the field and data-handling scope.

## GitHub publication

The target branch is `main` in both repositories. The existing backend history starts the split at `4be9dab`. The dedicated frontend was empty before the transfer. The original working checkout and its pending changes were preserved. Both local releases were prepared independently. Authenticated push dry runs could not obtain a usable GitHub credential. An account with write access needs to publish and verify the frontend commit first, then publish the fast-forward backend commit. Retain the hosted backend branch as it stands until the frontend publication is confirmed.
