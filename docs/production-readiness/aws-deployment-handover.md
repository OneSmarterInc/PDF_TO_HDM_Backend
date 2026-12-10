# AWS team handover for Claims PDF Reader

Use this handover to prepare isolated AWS staging with synthetic documents. The publication status and local validation results are recorded in the [split deployment guide](split-repositories.md). Production acceptance requires AWS staging evidence. [Code audit and outstanding gates](aws-deployment-audit.md)

## 1. Project overview

Claims PDF Reader accepts authenticated uploads of claims and payment PDFs. It extracts structured values, compares reader evidence, lets staff review fields beside the PDF, and exports results. The validating benchmark used synthetic digital and scanned claims, including both original regressions. On Windows at a configured 2 vCPU and 8 GiB, both cache-disabled modes completed 36/36 PDFs with exact parity on all 390 text fields, including 153 matching NEED REVIEW decisions, and zero model timeouts. The prior 387/390 result was superseded. [Executed uninterrupted benchmark](uninterrupted-parity-benchmark.md)

## 2. Current architecture

Nginx serves the React/Vite browser UI. Django/Waitress handles the REST API, authentication, ownership and upload admission. The backend process supervises a private, token-protected Node OCR worker. The worker renders with PDFium and reads structured text with RapidOCR, Tesseract and local OvisOCR3. PostgreSQL stores queue state, uploaded originals, page previews, extracted JSON, sessions and audit events. The worker owns a database advisory lease and reclaims interrupted work. Scratch storage is disposable.

The backend task requires a digest-pinned portal image and a local Ovis sidecar. Its `/healthz` checks PostgreSQL, the worker and the approved Ovis model alias. The independent frontend service uses the same HTTPS listener. [Portal entry point](../../run_portal.py) · [Backend template](../../deploy/aws-cloudformation.json) · [Build and routing contracts](split-repositories.md)

## 3. Recommended AWS architecture

| Layer | Staging choice and reason |
| --- | --- |
| Client ingress | ACM HTTPS on an ALB. Keep instances private. Permit only the ALB security group to reach portal port 4317. Use the exact authorized origin and AWS-team-approved access controls. |
| Portal and worker | One Linux x86_64 ECS Fargate task initially sized at 2 vCPU and 8 GiB, with one document slot. Keep Django and its worker together so the existing loopback API and lifecycle supervision still work. Use one active task per database. |
| Inference | Run the CPU-only Ovis sidecar in the backend task, bound to loopback. Use staging measurements to assess task sizing and throughput. |
| Data and queue | Use private RDS PostgreSQL for the app and its existing durable queue. Redis/ElastiCache and SQS are unnecessary for this release. A future managed queue would require durable enqueue-to-commit consistency and idempotent delivery across workers. |
| Object storage | Keep claim assets in PostgreSQL for the first release to preserve current ownership, atomic completion, deletion and restore behavior. Consider private encrypted S3 for approved logs or artifacts. An S3 claim-storage migration is a separate project driven by storage and restore measurements. |
| Operations | ECR for immutable images, Secrets Manager for runtime and operator secrets, CloudWatch Logs/Container Insights for operations, and an approved alarm destination. |

Fargate containers in the same task can communicate over localhost and share the task resource budget. Treat the Windows commit measurements as a sizing starting point. Linux cgroup and file-mapped model behavior require staging measurements. [Fargate networking](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/fargate-task-networking.html) · [Task sizing and GPU limits](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/task_definition_parameters.html)

## 4. Required AWS resources

- **Existing inputs for the stack:** AWS account and region, VPC, public ALB subnets and private task subnets across the approved availability zones, ACM certificate, DNS zone, RDS security group and verified database endpoint, and runtime secret ARN. Prefer an isolated nonproduction account or environment and an independent database for staging.
- **Create or configure in the authorized environment.** Use private ECR repositories for the frontend, backend and model, ECS services and task definitions, two target groups on a shared HTTPS ALB, and a DNS alias. Supply private RDS PostgreSQL with subnet and parameter groups, Secrets Manager secrets, IAM policies and KMS grants where needed, and CloudWatch logs and alarm destinations. Allocate backend ephemeral storage for the application and model layers plus render and export scratch.
- **Networking:** approve NAT or required VPC endpoints and DNS. A private ECR flow needs image API and registry access and access to its backing S3 layers, plus connectivity for Secrets Manager and CloudWatch Logs. Scope egress to the necessary services and DB using the account's network pattern. Do not expose port 8085 or the private worker port.
- **Template coverage.** The backend template owns the ALB, API routing, network wiring, API/Ovis task, logs and alarm. The frontend template uses its HTTPS listener, VPC and cluster and owns the frontend target and service. Supply the ECR repositories, RDS, ACM, DNS and notification/security controls through the account's change process. [AWS runbook](../AWS_DEPLOYMENT.md) · [Backend template](../../deploy/aws-cloudformation.json) · [Frontend repository](https://github.com/OneSmarterInc/PDF_TO_HDM_Frontend)

## 5. Required environment configuration

| Setting | Staging / production contract |
| --- | --- |
| `NODE_ENV`, `HOST`, `PORT` | `production`, `0.0.0.0`, `4317` in the private portal task. These are image defaults. |
| `APP_ORIGIN`, `TRUST_PROXY` | Actual approved HTTPS origin with no path or trailing slash. `TRUST_PROXY=alb` only with ALB-only ingress, X-Forwarded-For append and client-port forwarding disabled. |
| `DATABASE_URL`, `DATABASE_SSL_MODE`, `DATABASE_SSL_CA_FILE` | Inject the runtime PostgreSQL URI via Secrets Manager. Use `verify-full` and the approved RDS CA bundle. The image defaults to `/app/certs/rds-global-bundle.pem`. Supply SSL settings separately from the URI. Size the Node pool and account for Django connections and the lease. |
| `TEMPORARY_PASSWORD` | Current production startup/template expects this secret even though account creation uses unique temporary passwords. Preserve an actual legacy denial value on a migration where pending accounts could use it. Otherwise use an approved unused secret that passes startup validation. Never distribute it as a shared login. |
| `OCR_OVIS_ORIGIN`, `OCR_OVIS_MODE`, `OCR_REQUIRE_OVIS` | Template pins `http://127.0.0.1:8085`, `single` and `1`. Admission readiness depends on the configured model. Reserve `independent` for nonproduction experiments. |
| `VITE_API_BASE_URL`, `API_ORIGIN`, `FRONTEND_ALLOWED_ORIGINS` | Build the frontend with `/api` and share the public HTTPS origin. Leave the optional backend API origin and CORS allowlist unset on this route. Prefer exact allowlists when an approved separate API hostname is required. |
| `OCR_AI_API_KEY`, `OCR_AI_ENDPOINT`, `OCR_AI_MODEL` | Omit the external provider settings from the Ovis task. A nonblank key takes precedence over local Ovis and sends cropped claim images and labels to the configured HTTPS endpoint. The adapter was mock-tested, and a live provider requires separate approval, credentials and synthetic validation. |
| `OCR_JOB_CONCURRENCY`, `OCR_NEURAL_THREADS`, `OCR_FIELD_PROCESSES` | Start at 1 / 2 / 2 to match the local capped setup. Review the same task CPU and memory budget before changing any of these. Leave selective close-ups off for staging. |
| `MAX_QUEUED_DOCUMENTS`, `MAX_PENDING_DOCUMENTS_PER_USER` | Template defaults 60 / 20. Set 30 / 8 for the matched soak when comparing to the QA profile. Confirm acceptable waiting time and 429 recovery before choosing production limits. |
| `RUNTIME_DIR`, `PYTHON_PATH`, worker settings | Keep `/app/.runtime` and `/tmp` writable, everything else read-only. The image uses `/opt/venv/bin/python`. Let the supervisor generate `OCR_WORKER_TOKEN` and set the private port unless the platform has a documented need to override. Leave `LOCAL_READER_NO_LOGIN` unset. Keep `OCR_PROFILE` off except for planned restricted diagnostics. |
| Migration and bootstrap only | Inject `MIGRATION_DATABASE_URL` and `DATABASE_RUNTIME_ROLE` into a one-off migration step, then `BOOTSTRAP_USERNAME` and `BOOTSTRAP_PASSWORD` into an isolated runtime-role bootstrap step. Keep these out of the long-lived application task. |

Secrets are supplied by the AWS team through the task definition's secret references. Coordinate a replacement task after rotation because a running ECS task retains the values it received at launch. [ECS secret injection](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/secrets-envvar-secrets-manager.html) · [Configuration template](../../.env.example)

## 6. Deployment sequence

1. Review evidence scope and use synthetic documents for staging. Confirm required-reader health, deployed mode and NEED REVIEW behavior.
2. In clean Linux CI, run unit and integration tests, build all three images, create SBOMs and run current dependency and image scans. Supply backend and Ovis image tags to `scripts/test-container.cjs`. Run CloudFormation schema lint and review both change sets. [ECR scanning](https://docs.aws.amazon.com/AmazonECR/latest/userguide/image-scanning.html)
3. Use a fresh checkout or a fresh release destination when packaging. For a local archive, run `npm run build -- --release-dir=tmp/aws-handover-verification/release-candidate` from the repository with the parent directory already created and a destination that does not exist. Compare the file list and digests with the manifest. Keep the reused desktop `dist` private. Docker uses a fresh destination of its own inside the build context.
4. Publish the three tested immutable image digests to private ECR after change and cost approval. Prepare networking, secrets and the isolated RDS database. Run migrations and bootstrap, then enable one backend task with the Ovis sidecar.
5. Verify API readiness and supply the backend stack's listener, cluster and ALB security group outputs to the frontend stack. Enable the frontend task, activate the approved DNS path and execute the staging checklist. Archive evidence with the three image digests and task revisions.

The disposable Linux test script shares the Ovis network namespace with the backend and publishes only the portal port. The staging frontend uses the shared HTTPS ingress described in the [deployment guide](split-repositories.md).

## 7. Database and storage setup

Use a compatible RDS PostgreSQL version approved in the target region. Configure a private endpoint, encryption at rest, backup retention, deletion protection, and availability appropriate to the agreed service objectives. Require TLS at the server with `rds.force_ssl` and validate the CA and endpoint hostname in both Django and Node. A working TLS connection and a rejected wrong-host/wrong-CA connection are both acceptance evidence. [RDS PostgreSQL TLS guidance](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/PostgreSQL.Concepts.General.SSL.html)

Provision separate migration-owner and least-privilege runtime roles. From the packaged release, run `node scripts/migrate.mjs` with operator-provided migration settings. It serializes migrations, stores checksums and grants runtime access. Verify a second run applies no new migrations. Run `node scripts/bootstrap-admin.mjs` only for initial admin setup using runtime DB privileges and temporary operator credentials. Avoid granting the portal owner or DDL privileges. The runtime role may append audit entries and must be unable to mutate or truncate the audit table.

Start staging with synthetic assets. If importing approved existing records later, use a separate restore destination, reconcile owner grants, document/asset counts and asset bytes, and review imported saved-review provenance. Record backup retention, deletion policy, encrypted snapshot access and RPO/RTO. Rehearse point-in-time recovery to a new instance and verify the restored owners, sessions/audit policy, original PDFs and result integrity before any cutover. [Database design](../DATABASE_DESIGN.md) · [RDS point-in-time recovery](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_PIT.html)

## 8. OvisOCR3 deployment

Build a separate Linux x86_64 model image on the approved base, with the verified llama.cpp source/build revision and matching OvisOCR3 Q8_0 weights and F16 projector. The Windows benchmark used llama.cpp build 13098 at commit `7b9a6d7ec`. Record the Linux binary digest and verify the model and projector against the hashes below. Obtain approval for the original model and the converted artifact provenance and distribution terms before placing them in ECR. Package weights read-only or mount an approved pinned artifact and verify it before serving. Keep logs free of images, prompts and extracted values. [Benchmark asset hashes](../../tmp/ocr-uninterrupted-parity/model-checksums.json)

| Asset | Benchmark SHA-256 |
| --- | --- |
| `OvisOCR3-Q8_0.gguf` | `11af29712f08d7f76e6ec06e25d368cc5e25259d51d9fe6cf5ddbb9f1b894ca6` |
| `mmproj-OvisOCR3-F16.gguf` | `698d199cf44ff10f99825bbd71ad9715e03a6cf7ad041c8ec1db979bfce905cd` |

Initial equivalent launch command, with the two files supplied by the model image or mount:

```sh
llama-server --model OvisOCR3-Q8_0.gguf --mmproj mmproj-OvisOCR3-F16.gguf \
  --alias ovisocr3 --host 127.0.0.1 --port 8085 --ctx-size 8192 \
  --parallel 2 --cont-batching --threads 2 --threads-batch 2 \
  --n-gpu-layers 0 --cache-ram 0 --reasoning off --no-webui
```

Keep the portal's `single` lane, one in-flight request, and its existing 60-second local HTTP deadline. The two model slots reproduce the local server settings. Add the model sidecar as essential, an ECS-declared `/health` check and startup dependency, and ongoing readiness that can detect loss of inference. Confirm health with an end-to-end synthetic crop after model load, and verify that stopping the model does not silently permit a two-reader result. ECS startup dependencies alone do not provide ongoing readiness. [ECS task health](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/healthcheck.html) · [Container dependencies](https://docs.aws.amazon.com/AmazonECS/latest/APIReference/API_ContainerDependency.html)

## 9. Security requirements

- Use synthetic data until the organization approves data classification, access, residency, retention and applicable agreements and service eligibility. Keep real claim fields inside the approved boundary, including model inference, backups, logs and exported files. [AWS HIPAA-eligible services reference](https://aws.amazon.com/compliance/hipaa-eligible-services-reference/)
- Use role separation, scoped secret/KMS grants, non-root containers, read-only roots and narrowly scoped scratch volumes. Restrict operator access and review effective ingress/egress, VPC endpoints and IAM in the actual account. Verify browser security and authenticated owner scoping end to end. The app uses local accounts with a six-character minimum. Use long operator passphrases and confirm whether the organization requires MFA or SSO before production.
- Validate upload sizes and page counts, malformed/encrypted file behavior, traversal defenses, temporary-file cleanup after failed jobs, and abusive upload/concurrency scenarios. Decide whether the approved ingest boundary requires malware quarantine or extra native parser isolation before real documents.
- Run a full source/history and image secret scan through approved tooling. The limited audit check covers known paths and credential markers. Protect temporary QA logs and exclude them from packages. Preserve scoped audit history and ensure exports cannot be interpreted as automated success when their reader evidence is incomplete.

## 10. Monitoring and alerting

| Signal | AWS staging requirement |
| --- | --- |
| ECS and ALB | Alarm on no healthy target, missed desired tasks, deployment rollback, task replacement loops, OOM stops, and sustained ALB 5xx/latency. Confirm actual incident routing with a test alarm. |
| Resource use | Capture task/container CPU and memory, Linux cgroup peak and OOM events, ephemeral storage use, and model warmup. Correlate with the document queues and tail latency; avoid logging claim content. |
| OCR and queue | Add or derive redacted metrics for queued count, oldest queued age, job processing time, admission 429s, failed jobs, retries, model timeouts and incomplete reader evidence. Alert on the third-reader health check failing and on unexpectedly missing evidence in a synthetic canary. |
| PostgreSQL | Monitor storage/IOPS, connections, CPU, errors, backup age, restore drill evidence, and failover duration. Set thresholds against staging and agreed service targets. |

The template's retained 30-day log group, Container Insights and one unhealthy-target alarm are starting points. Wire notifications, decide retention and access, and test incident ownership before launch. [Existing alarm](../../deploy/aws-cloudformation.json)

## 11. Staging validation checklist

- [ ] Linux package/image manifests, vulnerabilities and CloudFormation validation are archived for both digests. Verify read-only/non-root execution and writable UID-accessible scratch volumes.
- [ ] Startup rejects missing reader, unsafe mode or unapproved API configuration. Frontend and API respond through their designated ingress routes. The required model runs with cache disabled and is reachable only inside the backend task.
- [ ] Run the same 36 synthetic PDFs in six waves under the task cap and a multipage sample. Verify raw attribution, every in-scope reader, field matching, NEED REVIEW reasons, checkbox/saved-review policy and owner-scoped previews/exports. A missing, malformed or timed-out model response must withhold a field or stop processing safely.
- [ ] Exercise concurrent upload/backpressure, repeated notifications, duplicate and new-copy uploads, in-flight delete, failed retry and task replacement. Compare stored versions, assets and commit audits; previously completed work should stay unchanged.
- [ ] Test RDS TLS and rejected invalid hostname/CA, lease loss/managed failover, a separate restored database, and bootstrapping/migration with scoped credentials. Capture recovery durations and restore integrity.
- [ ] Confirm HTTPS, redirect, login rate limits, secure cookies, CSRF and role/owner boundaries through the actual ALB. Verify notification delivery, redacted logs, Linux memory/headroom and measured queue/latency targets under steady load.

## 12. Production deployment checklist

- [ ] AWS, security, application, QA and database owners sign the staging evidence, accepted SLOs, audit/evidence policy and real-data approval.
- [ ] Lock both approved image digests, task revision, `single`, cache disabled, verified TLS and least-privilege IAM. Keep current validation and rollback artifacts in restricted storage.
- [ ] Confirm backup status and tested restore, previous compatible three-reader task revision, maintenance window and on-call ownership. Apply reviewed migrations once; do not run migration privileges in the service.
- [ ] Start one task, run the smoke canary, check the evidence and notifications, and open the approved ingress. Hold at one active coordinator until an explicit tested design changes the lease topology.

## 13. Rollback

Pause new admissions or close ingress if the service cannot preserve reader coverage or document integrity. Restore the previous **compatible three-reader** portal and model digests and task configuration through the deployment system, and verify the returning task has the lease, the approved model, required comparison and the same durable rows. An earlier two-reader task definition is unsuitable as a live rollback target. If there is no compliant prior image, hold the service offline and retain the database. With one active task and the current rolling limits, plan for a service interruption while it is replaced. ECS circuit-breaker rollback needs a prior successful deployment. [ECS deployment settings](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/service_definition_parameters.html)

Do not hand-edit applied migrations or drop tables to roll back the application. If a data restore is necessary, stop writes and restore to a separate instance/DB. Verify and reconcile changes since the restore point before switching the runtime secret and replacing the task. Recheck pending and sampled completed documents, permissions and audit records after switching.

## 14. Known limitations and outstanding work

- Strict mode reads structured text with all three readers and performs fresh OCR for identical uploads. Checkboxes, imported reviews and manual corrections retain separate provenance. Review their evidence scope before admitting real data.
- The Windows soak verified exact parity and local failure behavior. It did not verify Linux container qualification for this exact release or any AWS staging, managed failover or account-level security controls. Host power changes confounded the local mode throughput comparison.
- A live API provider is a separate integration. The local Ovis route does not require an AWS GPU based on existing measurements. Only the staging workload can justify a GPU or a higher task size.
- The packaged application has one coordinator per database, uses PostgreSQL for binary assets and has no dedicated upload quarantine. Measure RDS growth, retention and restore time before changing storage or queue technology.

## 15. Responsibilities and approvals

| Owner | Decision or deliverable |
| --- | --- |
| Backend team | API compatibility, required-reader enforcement, worker and migrations, evidence provenance, both backend image builds and synthetic parity tests. |
| Frontend team | React image, public API base and browser integration through approved ingress. |
| AWS platform team | Account/region, subnet topology and endpoints, ECR, task definitions, sidecar and model storage, ACM/DNS, effective IAM/KMS, ingress/egress, deployment and cost approval. |
| Database team | RDS version/topology, owner/runtime grants, migrations, TLS and parameter group, capacity, failover, backups, PITR and restore rehearsal. |
| Security and data owners | Approved handling of claim data, model provenance and external-provider decision, access/retention, ingress/scanning controls and sign-off to admit real data. |
| QA and on-call owners | Staging corpus and failure injection, acceptance thresholds, alarm routing, procedure drills and recorded production go/no-go. |

See [local split validation and outstanding staging gates](split-repositories.md).
