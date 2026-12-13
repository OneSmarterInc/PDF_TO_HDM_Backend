# Portal audit changes

Deploy the backend and frontend together. No schema migration is required.
Keep the existing OCR memory and CPU settings. The four new backend settings
are optional. They apply at process startup.

## Settings and rollout

| Variable | Default | Effect |
|---|---|---|
| ALLOW_PERSONAL_AI_KEYS | 0 | Production rejects external API key connections and field checks. Local server inference and key removal remain available. |
| CROSS_SITE_SESSION | 0 | Keeps Strict cookies. Set to 1 only for a production HTTPS frontend on a different site. |
| DOCUMENT_RETENTION_DAYS | 0 | Off. A positive whole number enables permanent cleanup. |
| OCR_WORKER_ID | empty | One worker per database. For replication, give every worker a unique stable ID. |

- Confirm NODE_ENV=production. Enabling personal keys allows users to choose their own provider accounts. The switch cannot validate vendor agreements. Keep it off until the organisation approves the exact service, account and data flow.
- The two onesmarter.com subdomains are same-site over HTTPS. Keep Strict there. For a cross-site deployment set APP_ORIGIN and FRONTEND_ALLOWED_ORIGINS to the correct trusted origins. Browsers that block third-party cookies may still require a same-site proxy. Keep origin and CSRF checks enabled.
- New passwords require 15 to 128 characters. Existing hashes continue to work. Login throttling uses source address and username together plus the address-wide limit. Configure TRUST_PROXY only behind the corresponding trusted proxy. Users behind one NAT share address limits.
- Choose a retention period with the data owner. Preview the affected completed and failed rows using updated_at before enabling. Existing records are included. Every minute up to 50 qualifying documents per worker and their cascading assets are deleted. This does not purge audit logs, backups or separately imported reviews. Returning the setting to zero only stops future purges.
- Start with one worker on the small host. Drain and stop the old worker before switching modes. Use separate compute budgets, the same database, distinct ports or containers and direct PostgreSQL sessions supporting advisory locks. The same worker ID cannot start twice. Replicas share queued jobs using document locks and publish snapshots approximately every three seconds. Route manual AI status to the originating instance using session affinity. Load test before scaling. Each replica has its own OCR and export capacity.
- Unexpected interruption counts against a three-attempt limit before assets load. A fourth claim marks the document failed. A manual retry resets the count. A clean shutdown that saves queued state clears the count. Inspect failure logs before manually retrying. Recovery may redo OCR since the last saved evidence.
- Excel exports wait in a bounded queue per worker. After 20 seconds or eight waiting requests clients may still receive HTTP 429. Test concurrent exports against proxy deadlines.
- Page previews revalidate ownership on every request. The browser may privately store previews. Original PDF downloads retain no-store. Cache only fingerprinted JS and CSS for long periods.
- The reader uses incremental field updates when it holds a matching cursor. First loads, restarted workers, remote snapshots, saved corrections and completion can use full results. Recheck bandwidth with a long PDF and multiple viewers.
- Verify representative hospital and payment layouts against reviewed results. Only selected header fields can appear early. Provider numbers and dynamic service rows require full coverage. Recheck timing under the actual CPU quota.

## Deployment smoke tests

Check login from the deployed domain, rejection of external AI requests, a 31-page rejection before queue insertion, recovery after a worker interruption, manual retry, simultaneous exports, a 30-page scan and user edits during incremental updates. Monitor worker memory, CPU throttling, queue age, restart count and incorrect automatic acceptances. No production limits or retention durations were changed by the local tests.
