# Security and data integrity operations

## Recommended product principles

| Principle | Implementation |
| --- | --- |
| Account-centred design | Applications bind one customer and product; accounts bind the approved application, customer, product, and a unique asset. Payments, schedules, ledger entries, and control requests carry account or asset foreign keys. Payment initiation verifies the account/customer relationship. |
| Financial integrity | Provider-confirmed payments are validated and posted with allocations, statements, and audit records in one database transaction. Financial views must use posted ledger transactions as the source for balances; schedule rows are allocation state, not independent evidence that money was received. |
| Asset accountability | Origination reserves one matching in-stock device and leaves the account in `Pending Handover`. A staff handover must scan the reserved IMEI and record recipient acknowledgement before the account becomes active. Each account and asset can have at most one handover. |
| Approval accountability | Protected actions use server-side role gates and audit records. Application creators cannot decide their own applications, and device command makers cannot approve their own requests. Production approval limits must be configured to match the signed delegation matrix. |
| Workflow integrity | Applications must be approved before origination; origination requires a versioned terms snapshot, a balanced schedule, and a matching reserved asset. Payment initiation is blocked until handover is recorded; callback and device-control state transitions are validated server side. |
| Configurable governance | Origination snapshots retain the configuration version and accepted terms. Changes to the rule source must be reviewed, versioned, and limited to authorized administrators; do not silently edit the terms stored on an existing account. |

## Risks and mitigations

| Risk | Mitigation |
| --- | --- |
| Incorrect financing rules | Keep approved pricing and calculation terms in versioned configuration. Preserve the accepted application terms in `terms_snapshot_json` and the account's immutable `origination_snapshot_json`. Before changing a rule, obtain business approval and exercise boundary cases such as minimum and maximum deposits, rounding, term limits, and affordability thresholds. |
| Duplicate or fraudulent payment callbacks | Require the configured provider callback token, validate provider references, amount, account and payer, and enforce unique provider transaction and event references. Post payment allocation and ledger changes in a database transaction. Quarantine unmatched or invalid callbacks for reconciliation; replaying a known idempotency key must not post a second payment. |
| IMEI duplication or substitution | Validate the 15 digit IMEI check digit and enforce a database uniqueness constraint. Confirm the physical IMEI during controlled reservation and handover, and retain asset and handover audit history. Investigate any mismatch before activation or ownership transfer. |
| Unauthorised approvals or device restrictions | Enforce permissions on the server for every protected operation. Require a different user to approve device commands, and apply approval authority limits to financing decisions. Keep approvals and resulting actions in the audit record. |
| Integration downtime | Keep provider transactions in explicit pending, failed, or quarantined states. Retry transient provider work with bounded backoff through a durable queue or worker, monitor queue age and provider failures, and reconcile unresolved items against provider records using unique references. Document the manual reconciliation procedure before production launch. |
| Data exposure | Apply least-privilege application and database roles, HTTPS and database TLS, encrypted sensitive snapshots and backups, protected secret storage, and audit monitoring. Restrict customer reads to their own records and retain access to stored documents only for authorized roles. |
| Incorrect device unlock state | Treat payment completion and device-management acknowledgement as separate facts. Update an asset's restriction state only after an authenticated provider callback reports `Completed`; accept results only for sent commands, require a unique provider reference, and make exact terminal callback replays idempotent. Retain pending, sent, failed, and provider error outcomes on the control request for follow up. Reconcile device state with provider and physical asset records. |

The API and schema implement the callback validation, transaction, uniqueness, permission, audit, and state separation controls described above. Queue-based retry/backoff and document access controls depend on the production provider/worker and document-storage configuration; verify those operational components before launch.

## Application controls

- Passwords use scrypt hashes. Access tokens are HMAC-signed, checked against the current active user and role on each authenticated request, and expire after `AUTH_TOKEN_TTL_SECONDS` (8 hours by default).
- Privileged staff can enroll an authenticator app with `POST /api/auth/mfa/setup`, verify the shown secret in the authenticator, then enable it with `POST /api/auth/mfa/enable`. When enabled, Super Admin, Product Admin, Finance Approver, and Senior Approver sign-ins require a current TOTP code at `POST /api/auth/login/mfa`.
- API routes use role gates, JSON bodies are limited to 1 MB, login and general API requests are rate limited, and requests from unapproved browser origins are rejected. Production must set exact `CORS_ORIGIN` values and `TRUST_PROXY=1` only when the service sits behind one trusted proxy.
- For local development only, `ALLOW_FILE_ORIGIN=1` permits the browser `null` origin used by `file://` previews. Keep it disabled in production.
- The compatibility snapshot is AES-256-GCM encrypted in MySQL. The key is `DATA_ENCRYPTION_KEY`; keep it in the hosting secret manager and back it up separately from database backups. Losing it makes encrypted snapshots unrecoverable. Use cloud-managed encryption at rest for all database storage, replicas, and snapshots because normalized tables also contain customer data.
- Use HTTPS at the approved cloud/Safaricom ingress. The API enables HSTS in production. MySQL connections require TLS with `MYSQL_SSL_CA` in production.
- Never commit `.env` files. Keep provider tokens, bootstrap credentials, signing keys, and encryption keys in a host secret manager. Remove the bootstrap administrator password after first provisioning.

## Database permissions

Use separate identities for the runtime and schema migration. The runtime identity needs `SELECT`, `INSERT`, and `UPDATE` on application tables; it should not have `DELETE`, DDL, `GRANT OPTION`, or global privileges. Give the migration identity temporary schema DDL privileges only during a reviewed deployment, then revoke them. The database also rejects deletes on payment and ledger tables; correct posted entries with an approved reversal/adjustment.

Provider transaction IDs, idempotency keys, checkout IDs, provider event keys, asset IMEIs, and provider references have unique constraints. Payment callback posting, schedule allocation, ledger/statement writes, and reversal posting run in database transactions. The accepted application payload is retained as `terms_snapshot_json`; each financing account has an immutable `origination_snapshot_json` for pricing/calculation terms.

## Encrypted backup

Install `mysqldump`, `gzip`, and `age` on the backup worker. Create a MySQL option file readable only by the backup service account (mode `0600`) and set `MYSQL_CNF`, `MYSQL_DATABASE`, `BACKUP_DIR`, and `BACKUP_AGE_RECIPIENT` in its protected environment. The backup DB identity should have only the read/metadata privileges needed for a consistent dump.

Run from `backend/`:

```sh
MYSQL_CNF=/run/secrets/mysql-backup.cnf \
MYSQL_DATABASE=spectrum_credit \
BACKUP_DIR=/srv/encrypted-backups \
BACKUP_AGE_RECIPIENT=age1... \
./scripts/backup-mysql.sh
```

The script produces an encrypted, compressed dump and a SHA-256 digest. Store copies in a separate failure domain with retention, access logging, and delete protection. Schedule it and monitor failures; also enable the provider's encrypted automated snapshots and point-in-time recovery.

## Restore drill

At least quarterly, restore the newest backup to a newly created isolated staging database using a restricted restore identity. Decrypt with the separately escrowed `age` identity, verify the digest, and import the dump into staging. Load the matching `DATA_ENCRYPTION_KEY` from the secret manager, run `npm run db:migrate`, then start the API against staging and check `/api/health`, customer/account reads, a known statement, and audit history. Record backup timestamp, restored schema, check results, elapsed recovery time, and operator. Keep production untouched during the drill. A backup is not considered verified until this procedure succeeds.

The restore drill has not been run from this workspace because no MySQL instance or backup credentials are configured here.

## Local development database

Run `node backend/scripts/init-local-env.js` once to create `backend/.env` with random secrets and mode `0600`. The bootstrap administrator credentials are stored in that file. If Docker is installed, from the project root run `docker compose --env-file backend/.env up -d mysql`. Wait for the MySQL health check, then run `npm run db:migrate` and `npm start` from `backend/`. The Compose port binds to loopback only and stores development data in a named volume. Do not use this local template for production.
