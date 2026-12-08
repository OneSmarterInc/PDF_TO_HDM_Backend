# Project production readiness report

Audit date: 8 December 2026. Scope: current Windows working tree on `feat/react-django-migration`, including changes after commit `7d4cdc6`. This report supersedes historical release assertions for the current build. Tests that write data used a separate local QA database and synthetic PDFs.

## Remediation follow-up

| Audit item | Status |
|---|---|
| F1–F2, dependency advisories | Patched in the initial audit. Existing patched versions retained. |
| F3, shared initial credentials | New accounts and resets receive a generated account-specific password shown once to the administrator. A configured legacy shared password is denied for accounts still awaiting a change. Those accounts need an administrator reset. Existing personal passwords and the first-sign-in change workflow remain. Expiry, MFA and personal-password policy are open product decisions. |
| F4, imported reviews | Migration 002 adds an explicit owner mapping. It was applied to QA and the local app. An unassigned review is retained but skipped in favor of normal OCR. A transaction-backed QA test proved owner-only access to an assigned synthetic review. Approved owner assignments for historical reviews remain an operator task. |
| F10, error handling | Known authentication routes now return 405 with Allow for unsupported methods. React displays a reload screen after a rendering failure. Broader API method consistency and progress payload optimization remain open. |
| F5, F8, F9, F11–F13 | Current Linux/AWS qualification and backup/restore, capacity and storage changes, edge controls, CI and full accessibility remain open. No architectural rewrite was undertaken. |

The detailed audit below records the baseline. This follow-up records the current remediation state for findings that changed.

## 1. Executive summary

**READY FOR PRESENTATION WITH MINOR ISSUES.**

The local demo supports the full claim review workflow: signed-in upload, OCR, comparison with the source, corrections, exports, and an administrator workspace. Sign-in and document ownership are enforced on the server. Today’s tests covered failure recovery, a two-page claim, upload limits, and desktop through mobile layouts. Present with synthetic documents and allow time for OCR.

The score is **72.8/100**, an unweighted mean of ten engineering categories. It reflects local evidence and production gaps. A production launch with real claim data still needs owner approval for first-use credentials and imported review access, an exact-image security scan, staging, and data governance and recovery sign-off.

## 2. Architecture and stack

| Layer | Responsibilities |
|---|---|
| React 19 / Vite 8 | Login, reader, document listing, corrections, exports, user management and audit UI. The production build is served on the same origin as Django. |
| Django 5.2 / Waitress / WhiteNoise | Sessions, origin and CSRF checks, RBAC, document ownership, validation, database transactions, API and static files. |
| PostgreSQL / psycopg / node-postgres | Accounts, sessions, throttles, original PDF, rendered images, versioned OCR results and append-only audit events. Both runtimes use the same schema. |
| Node 24 private worker and Python 3.12 tools | One durable queue consumer per database, PDFium rendering, OpenCV preprocessing, RapidOCR ONNX and Tesseract English recognition, rule-based verification, and ExcelJS generation. |
| Runtime and deployment | Python supervisor launches the worker. The worker listens on loopback with a private token. Docker describes a non-root Linux runtime, and CloudFormation describes an ECS task behind an HTTPS ALB using an existing private RDS instance. |

On save, Django validates the field and document version, passes the corrected result to the worker for re-verification, then commits the new version and audit entry. The browser exports text and JSON from saved data. Excel uses the server-side worksheet builder. OCR and verification do not send documents to external AI services in the inspected runtime path. Recognition quality depends on English text, scan quality, and form layout.

## 3. Repository and maintainability

| Area | Assessment |
|---|---|
| `backend/`, `db/`, `frontend/` | Main boundaries are visible. SQL ownership predicates use bound parameters, but the API uses manual dispatch across a few modules. Keep a documented contract and separate presentation from policy as those modules grow. |
| `ocr-worker.mjs`, OCR modules and Python helpers | Extraction and verification rules are separately testable. The worker still combines scheduling, subprocess supervision, polling, persistence, cleanup and export. Extract those concerns behind the existing interfaces in small steps. |
| `frontend/src/reader.jsx`, `management.jsx`, `shared.jsx` | Several long JSX lines make review and debugging harder. Split document progress/results, admin forms and the session shell, retaining current behavior and selectors. Typecheck the actual React and worker modules incrementally. The existing TypeScript command covers only selected JS modules. |
| `public/`, `admin.mjs`, `audit-history.mjs`, `security.mjs` | Most old HTML and browser JS are historical comparison material. Django serves CSS, icons and the compiled bundle. Some Node helpers still support tests, bootstrap and worker audit events. Remove legacy packaging only after mapping those references. |
| `excel/`, `scripts/`, `test/`, `docs/`, `deploy/` | Two Excel paths exist: current ExcelJS and an optional legacy preview command. Tests mix portable unit tests and machine-specific QA scripts with shared fixture state. Keep dated reports as history and link the current runbook from README. No checked-in CI workflows were found. |
| Runtime artifacts | Local databases, credentials, caches, backups, outputs and virtual environments are excluded from source audit and production packaging. Inspected tracked source and configuration by subsystem, without reading private document contents. No circular dependency was confirmed on the active entry paths. A formal dead-code and cycle graph was not run. |

## 4. Prioritized findings

Severity considers likely impact. A package advisory rating does not establish exploitability through this app.

| ID / severity | Location and impact | Fix, evidence or next decision |
|---|---|---|
| F1 Critical advisory | `package.json`, `package-lock.json`: vulnerable `cross-spawn` was present transitively on Windows. No application path from PDF input into affected shell execution was confirmed. | Updated to 7.1.1. Clean npm install, audit and workbook/OCR tests passed. [Advisory](https://github.com/advisories/GHSA-ghv9-86vm-4v8m) |
| F2 High advisories | Same lockfile: `unzipper`, `minimatch` and dependent chains were flagged. Runtime Excel writes workbooks, and no public Excel import route was found. | Updated `unzipper` to 0.12.4, `minimatch` to 11.0.11 and `glob` to 14.0.8. Complete npm advisory scan returned zero findings. Archive and actual Excel tests passed. [Unzipper advisory](https://github.com/advisories/GHSA-2756-j7rr-9464) |
| F3 High | `backend/security.py:54`, `backend/accounts.py:30`: a shared temporary password plus a six-character minimum increases the risk of taking over newly created or reset accounts, including admins. | First-use change, Argon2id and throttling are in place. Decide on per-account expiring invitations or one-time passwords, stronger policy and MFA for privileged users. This changes account onboarding and needs product approval. |
| F4 High before real-data launch | `db/001_initial.sql:34`, `scripts/migrate.mjs`, `ocr-worker.mjs:132`: imported saved reviews are keyed by PDF hash without an owner. An identical PDF in a different workspace can receive the imported reviewed values. | Normal upload ownership passed. Independently approve treatment of historical reviews before importing real data. Recommended: add an owner or approved tenant scope by additive migration. Do not import shared real reviews until policy and provenance are confirmed. Inspected, no real records read. |
| F5 High release gate | `Dockerfile`, `deploy/aws-cloudformation.json`: older scan evidence does not qualify this image. Linux native wheels, OS advisories, ALB health, RDS TLS, graceful SIGTERM and rollback need current staging evidence. | Updated AWS runbook to distinguish prior scan evidence. Docker unavailable here. No AWS or production action taken. |
| F6 Medium fixed | `backend/urls.py`, `backend/middleware.py`: old health only checked PostgreSQL. Global Host validation could reject private target IP probes. | Health now checks DB and a bounded, authenticated worker request. Only the health path skips Host validation. Tests cover GET, 405 on POST, 503 when stopping and continued Host validation for normal routes. Verified both running localhost services with a private IP Host header. Actual ALB remains untested. |
| F7 Medium fixed | `scripts/qa-config.cjs`: test configuration previously allowed an ambiguous database and some scripts took an alternate target URL. | Rejects local app database matches, mismatched migration targets and alternate test URLs. Verified it accepts the separate local QA target. Existing QA suite passed. |
| F8 Medium | `ocr-worker.mjs`, `run_portal.py`, `backend/documents.py`: one OCR consumer and one Excel operation, long request threads and global queue cap cause contention. The template serializes ECS rollouts to honor the worker lease. | Separate stateless API and worker roles, implement transactional worker claims, per-user fairness and deadlines. Confirm failure semantics before changing concurrency. |
| F9 Medium | `db/001_initial.sql`, `backend/accounts.py`: binary assets increase PostgreSQL I/O, WAL and restore costs; broad substring filters and count/offset pagination become expensive on large datasets. Audit grows with usage. | Size storage with real file distributions. Use object storage and lifecycle controls if warranted. Inspect realistic plans before adding indexes or changing pagination. Define audit retention with the data owner. |
| F10 Medium | `frontend/src/`, `backend/urls.py`: there is no top-level React error boundary or systematic JSON error/Allow contract for every wrong-method route. Upload polling can give repeated large responses for long jobs. | Add a fallback with a request reference, document method contracts and typed API shapes, and split compact progress responses from completed results. |
| F11 Medium | `backend/security.py:69`, `deploy/aws-cloudformation.json`: forwarded client address handling relies on network topology. Audit events and IPs require controlled access and retention. | Keep the task private and reachable only through the designated ALB. Verify real header policy and limits in staging. Consider edge throttling and centralized audit export with restricted retention. |
| F12 Low | `scripts/build.mjs`, `frontend/index.html`, `tsconfig.json`: packaging collects legacy references, Vite warns about CSS served by Django, type coverage is narrow, and clean npm install reports a deprecated transitive package and install-script notices. | CSS and icons returned 200 in the live preflight. Document warnings, narrow the release manifest, and add CI with dependency, packaging, and smoke gates. |
| F13 Low / UX | `frontend/src/management.jsx`, `public/portal.css`: mobile tables fit inside a scrollable container but require horizontal navigation. Contrast, screen-reader output and physical-device behavior lack a formal audit. | Add a visible scroll affordance and perform keyboard, contrast and assistive-technology acceptance. Preserve the present design. |

Prior local fixes preserved and retested in the main workflow include durable cancellation, expired-link recovery, OCR failure messaging, unsaved navigation guard, worker exit reporting and first-run temporary-directory creation.

## 5. Security and access assessment

- **Verified:** separate role restrictions, document ownership on list and detail routes, cross-user denial for PDF/images/export/updates/deletion, password reset and session rotation, logout, first-use password change, CSRF and exact origin checks, upload limit and queue cap, private worker token requirement, and literal rendering of untrusted text in React.
- **Inspected:** Argon2id, compatibility with stored Node hashes, high-entropy session tokens hashed in the database, HttpOnly/Strict cookies, production Secure flag, idle and absolute expiries, CSP and frame restrictions, least-privilege SQL grants, generic errors, fixed subprocess executable/argument boundaries and fixed loopback worker destination. Public auth has no self-registration. Account creation is an administrator action. There is no email reset or self-service profile editor.
- Verified no tracked private paths and no matches for the checked key, token and credential signatures across 192 tracked files and 217 unique historical blobs reachable from HEAD. This pattern scan has false-negative limits and is separate from repository-hosted secret scanning.
- **Open:** F3–F5, F11 and independent penetration testing. No exploit reproduction was performed. No claim is made about every advisory ecosystem, OS layer, TLS environment, or regulatory requirement. Short-lived development login-free mode is disabled on the running portal and guarded against production activation.

## 6. Endpoint inventory

Public routes are under the same origin. “Owner” means the signed-in account that uploaded the file. Administrators also follow ownership rules. Mutating authenticated routes require exact origin and a session CSRF token. Dashboard and audit access require an administrator. Private routes require the worker token before processing.

| Endpoint | Method | Purpose | Auth / authorization | Validation and test status |
|---|---|---|---|---|
| `/healthz` | GET, HEAD | DB and OCR readiness | Public | GET and invalid-method checked; HEAD inspected |
| `/`, `/portal`, `/documents` | GET, HEAD | Workspace and owner history | Session, password changed | Portal/history browser tested; root redirect covered by preflight flows; HEAD inspected |
| `/login` | GET, HEAD | Login screen | Public | Browser tested |
| `/change-password` | GET, HEAD | Password form | Session | Browser tested |
| `/admin`, `/admin/users`, `/admin/audit` | GET, HEAD | Dashboard, users, activity | Admin | Browser and access tested |
| `/assets/*`, CSS, icons and favicon | GET, HEAD | Static UI | Public | Bundle, CSS and key icons checked at runtime |
| `/api/auth/login` | POST | Authenticate and issue session | Origin check | Username/password bounds, rate limit, invalid credentials and two roles tested |
| `/api/auth/me` | GET | Account state and CSRF | Session | Session, safe projection and expiry tested |
| `/api/auth/logout` | POST | Revoke session | Session | Revocation tested |
| `/api/auth/password` | POST | Change password and rotate sessions | Session | Current/new/confirm checks tested |
| `/api/admin/stats` | GET | Account and activity overview | Admin | Browser and access tested |
| `/api/admin/users` | GET, POST | Filter/page accounts, create account | Admin | Filters, validation, authorization and pagination tested |
| `/api/admin/users/{id}` | GET, PATCH | View/update account and status | Admin | ID, role, activation and account tests passed |
| `/api/admin/users/{id}/reset-password` | POST | Reset other account | Admin | Reset and session invalidation tested |
| `/api/admin/audit` | GET | List/filter audit | Admin | Date/user/module filters, pagination and read-only behavior tested |
| `/api/documents` | GET, POST | List owned files or enqueue upload | Session | PDF header, cap, queue limit, lists and retry tested |
| `/api/documents/{id}` | GET, PATCH, DELETE | Read status/results, correct, remove | Owner | UUID, field/version, cancellation, persistence and two-role isolation tested |
| `/api/documents/{id}/original.pdf` | GET | Download source | Owner | Ownership and source flow covered |
| `/api/documents/{id}/page-{n}.png` | GET | Rendered source page | Owner | Ownership and preview tested |
| `/api/documents/{id}/export.xlsx` | GET | Excel download | Owner | Completed-state guard, raw option and actual workbook tested |
| `/api/documents/{id}/exports/{txt,json}` | POST | Audit browser export | Owner | Format, readiness and downloads tested |
| Worker `/healthz` | GET used by Django | Worker readiness | Private token | Auth and readiness tested |
| Worker `/jobs` | POST | Wake worker after durable upload | Private token | Upload and restart recovery tested |
| Worker `/jobs/{id}` | GET, DELETE | Live status and cancellation | Private token | Browser processing/cancel and unavailable-worker contract tested |
| Worker `/verify`, `/export` | POST | Recheck results or render Excel | Private token | Indirectly exercised via corrections and exports |

Unknown browser paths return 404. API wrong-method behavior is not uniform; depending on dispatch and authentication some unsupported methods return 401/403/404 rather than 405. Full method matrix remains a follow-up.

## 7. Database and retention

Schema has unique usernames and session keys, primary and foreign keys, checked statuses, document-assets cascade, and an immutable audit trigger with runtime grants. Major workflows use transactions. Field versions protect against stale edits. The worker advisory lease limits the consumer count. The package migration runner has checksums and an advisory lock. Re-ran packaged migrations twice against QA, with zero review imports. Runtime DB tests verified rollback, referential integrity, grants, cascade and audit invariants. Existing schema migrations were preserved.

Current connections use persistent Django connections per serving thread and an independent Node pool. There is no evidence of row-by-row lookup in account list rendering. Workload risks include read/write amplification from bytea and JSONB, substring filters, expensive deep offsets and long saves/exports. Review exact-hash behavior before importing historical data. Validate encryption, backup retention and restore into a new staging database before launch. A fresh restore rehearsal and cross-database cutover were not run.

## 8. Functional, UI and accessibility evidence

Fresh QA exercises covered login, logout, creation and password reset, role changes, last-admin protections, dashboards, searchable activity, filtering/pagination, mobile navigation and dialogs, upload confirmation, unsupported files, extraction, page separation, correction and re-verification, all three exports, failure/retry, current document isolation, and recovery after a worker process-tree restart. Synthetic tests cover English claims and blank controls, not all supported layouts or scan qualities.

Browser tests covered 32 route/viewport combinations at 1440, 1280, 768 and 390 px, plus narrower branding and keyboard/reduced-motion checks. Inspected the desktop dashboard and mobile account modal screenshots. Labels and visible focus are present and layout retained its visual identity. Account tables scroll horizontally on mobile. Checked screens reported no script errors or page overflow. Assistive-technology and formal contrast audits remain open.

## 9. Performance and capacity

Controlled single-client QA measurements, 20 requests per read route, including response JSON parsing:

| Operation | Median | p95 |
|---|---:|---:|
| Session lookup | 8 ms | 13 ms |
| User listing (20 rows) | 11 ms | 13 ms |
| Audit listing (20 rows) | 18 ms | 20 ms |
| One Excel export (11,556 bytes) | 1.629 s total | Single observation |

On the small fixture set PostgreSQL chose a sequential scan for a simplified owner query. This does not establish an index defect. The active React bundle was approximately 273 kB raw and 84 kB gzip from the build. CPU-intensive OCR, full-size buffers and images, long Excel requests, queue contention, database I/O and frequent polling are likely to fail before basic page navigation.

| Concurrent users | Assessment, not a capacity guarantee |
|---|---|
| 10 | Mostly reading may be manageable. A burst of uploads can fill the QA queue after three accepted jobs even with few users. |
| 100 | Model the upload fraction and polling cadence. One worker and synchronous exports can dominate wait time. Track queue age, 429s, memory and DB connections. |
| 1,000 | Decouple frontend/API from workers, use durable competing consumers, object storage and bounded polling. Plan connection budgets and timeouts before testing. |
| 10,000 | Requires a separate architecture and capacity exercise for admission, availability, storage retention, worker autoscaling, observability and cost. |

No concurrent benchmark was run. Use a seeded staging database and mixed read/upload/export workloads, ramp 10→100→1,000 with declared budgets, then evaluate whether a 10,000-user scenario is warranted. Record p95/p99, queue wait/processing duration, memory, CPU, disk/WAL, error rates and recovery.

## 10. Build, deployment and evidence

| Check | Result |
|---|---|
| Node dependencies | Clean `npm ci` installed 230 packages. Windows initially held a native module open; retest passed after stopping idle local processes. Install reported a deprecation and script notices. |
| Node advisory check | Complete `npm audit` returned 0 findings after updating the lockfile. |
| Python | `pip check` passed; `pip-audit` found no known vulnerabilities in the pinned set. Lock has exact versions but no package hashes. |
| Static and build | ESLint, configured TypeScript check, Django system checks and `git diff --check` passed. Production package built with 98 files; CSS build warnings covered by live asset smoke test. CloudFormation JSON parsed locally. |
| Unit/contract | 53 JavaScript, 10 Django, 9 Python image tests passed. |
| Integration | 12 account, 8 reader, 2 recovery suites passed, plus migration browser flow, two-page OCR, upload/security boundaries and DB contract test. |
| Migrations | Packaged migration reruns passed twice against QA. No fresh RDS or container migration run. |
| Local demo | Port 4317 health, login, static assets, protected routes and synthetic sample availability passed. Login remains enabled. |
| Container and cloud | Blocked by unavailable Docker and provisioned staging infrastructure. No deployment, production DB operation or production load test. |

Logs and numeric performance evidence are under ignored `output/`; screenshots use QA data. No raw credentials or reportable source-document data were copied into this report.

## 11. Release priorities and scores

1. Before a real-data pilot: agree on account issuance, MFA and legacy review ownership. Confirm retention, encryption, access review and handling of sensitive claim data with the owner.
2. Build and scan the exact Linux image. Use staging to qualify TLS, ALB readiness, representative OCR, rollback and backup restore. Obtain approval before touching live infrastructure.
3. Add CI for repeatable installs, tests, secret/advisory scans and artifact promotion. Track worker readiness, queue time, retry and cancellation rates, document and backup growth, and API latency.
4. Before scaling: split API and worker lifecycles, define idempotent job ownership, add fair admission, then benchmark. Improve mobile table access and formal accessibility coverage.

| Category | Score | Reason |
|---|---:|---|
| Architecture and code quality | 74 | Clear runtime boundaries and reusable OCR rules; dense JSX, manual dispatch and legacy overlap. |
| Security | 70 | Auth, owner checks and registry audits verified; shared onboarding, review scopes and real deployment controls remain. |
| Functionality | 91 | Main reader/admin flows and failure cases proved locally; OCR input coverage is finite. |
| API and routing | 81 | Authenticated route contract has good workflow coverage; method handling and schemas need work. |
| Database | 76 | Constraints, transactions and grants verified; binary growth and restore qualification remain. |
| UI/UX | 84 | Responsive reader and forms verified; mobile table usability and accessibility evidence incomplete. |
| Performance | 74 | Local read timing is good; CPU-heavy OCR and exports, single-client evidence only. |
| Scalability | 47 | One worker, DB binary assets, one task and no concurrent benchmark. |
| Reliability | 76 | Durable queue, cancellation and restart tested; dependency readiness improved, production fault and restore drills pending. |
| Deployment readiness | 55 | Package and local startup work; current image and cloud acceptance are outstanding. |

**Status key:** verified and working means exercised successfully in local/QA; fixed and retested appears in F1, F2, F6 and F7; inspected only includes topology and scaling assumptions; untested includes fresh restore and full access-method matrix; blocked includes current Linux image and cloud checks; requires approval includes changes to account/review policy and live rollout.
