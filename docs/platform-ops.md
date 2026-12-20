# Platform operations

The Platform operations console exposes six operational workflows. Workspace administrators configure them; workspace viewers can inspect safe status. API mutations require the `admin` scope. Every route is workspace scoped. No adapter is provisioned or contacted until explicitly configured or enabled.

## Git-backed definitions

Create a Git repository for a set of workspace flows. This is separate from [Projects](/docs/projects), which organize your workspace. TestImprint creates an isolated local Git repository under `TESTIMPRINT_GIT_DIR` (default `var/git-definitions`) and commits `testimprint.manifest.json` on a new `testimprint/review-*` branch. Manifests include content hashes, flow definitions, linked cases, and referenced fragments. Known workspace secrets are redacted; variable references should be used in source definitions.

Configure an optional server-side remote with `TESTIMPRINT_GIT_REMOTE_<ADAPTER>=https://host/org/repo.git`, then select that adapter. Credentials belong in the operator's Git credential helper, never the URL or API payload. Only explicit **Commit & push** writes to the remote. Open the branch in the provider's normal pull-request workflow. Local Git hooks and the `ext` protocol are disabled. Fetching an explicit review ref reads its manifest and reports drift.

Importing changed flows creates ordinary Team Lab flow drafts. It never overwrites published definitions; drafts still need a real validation run, independent review, and publication with the existing concurrency guards. Case and fragment differences are shown for review and are not silently applied. A changed manifest hash invalidates an import request. Retain old Git branches according to your repository policy.

## Durable integration outbox

The existing run, healing, and schedule emitter now persists an encrypted `IntegrationOutbox` row before attempting delivery. GitHub App completion also enqueues through this path even when notification policies mute regular notifications. An event/destination unique key deduplicates repeated emission. Delivery uses a leased compare-and-swap claim, bounded HTTP timeouts, eight attempts with exponential backoff capped at one hour, and a dead-letter state. Expired delivery claims recover after restart. The health watchdog drains due work every minute, and emission also wakes a drain.

Generic webhook retries retain `X-TestImprint-Delivery` and `Idempotency-Key`. This is **at-least-once** delivery: a receiver must deduplicate that key because a remote write can succeed before the acknowledgement is lost. Email and third-party APIs have their own idempotency semantics; do not assume exactly-once external effects. Administrators can explicitly replay dead letters. Disabled/deleted destinations fail and remain visible rather than reporting success. Payload bytes and credentials are not returned by the console.

## Runner fleet and planning

The durable SQLite Run queue remains authoritative. Claims favor workspaces with fewer active workers, age waiting work after five minutes, then use observed historical flow duration. The planning endpoint uses longest-duration-first bin packing; unknown flows default to 60 seconds.

Default execution uses isolated Node worker processes. Fleet policies scale the local child count from queue depth between minimum and maximum workers, bounded by `RUN_FLEET_MAX_WORKERS` (or existing `RUN_WORKER_CONCURRENCY`, default 2). A policy does not reserve idle worker processes. Leases, fencing, heartbeat recovery, and graceful drain remain active.

To enable the container adapter, configure:

```sh
TESTIMPRINT_RUNNER_IMAGE=registry.example/testimprint@sha256:<64-hex-digest>
TESTIMPRINT_RUNNER_DATABASE_DIR=/absolute/shared/database-directory
RUN_FLEET_MAX_WORKERS=8
```

Use the same absolute `DATABASE_URL` path inside and outside the container. Absolute `SCREENSHOT_DIR`, `SNAPSHOT_DIR`, and `MOBILE_APP_DIR` are mounted if set. The image must contain the app, Node/tsx, matching browser binaries, and runtime dependencies. Both adapters use a runtime environment allowlist: database/decryption keyring, artifact/browser paths, locale and explicit network policy. API signing, AI/email provider, Git, and Vault operator secrets are excluded; dotenv and Prisma env-file reloading are disabled for isolated children. If runners need S3 or Redis, provide dedicated `RUNNER_AWS_ACCESS_KEY_ID`, `RUNNER_AWS_SECRET_ACCESS_KEY`, optional `RUNNER_AWS_SESSION_TOKEN`/`RUNNER_AWS_REGION`, and `RUNNER_REDIS_URL` credentials with restricted permissions. Process workers share the host filesystem and should execute trusted definitions; use containers for OS resource isolation. Container entrypoints run the worker directly and never run API migrations. Containers run with an init process, dropped Linux capabilities, no new privileges, and CPU/memory/PID limits. The container runtime executable defaults to `docker` (`TESTIMPRINT_CONTAINER_BIN` may be set by the operator). Availability requires configured runtime and image; launch failures remain execution failures. Private connectors can run on separate hosts. This is a single-host SQLite fleet, not a PostgreSQL or multi-host SQLite migration.

## Secret key versions and Vault

New secrets use authenticated AES-256-GCM envelopes `qv2:<key-id>:<ciphertext>`. Existing legacy blobs remain readable with `ENVIRONMENT_SECRET_KEY`. Configure a new current key and retain previous key material:

```sh
ENVIRONMENT_SECRET_KEY_ID=2026_11
ENVIRONMENT_SECRET_KEYRING='{"2026_11":"<long-random-key-material>"}'
```

The key ID is authenticated as associated data. Missing or tampered versions fail closed. **Rotate next 100 stored values** re-encrypts a bounded batch with compare-and-swap guards, including frozen run environments, managed accounts/sessions/data, outbox payloads, and sealed feature records. Repeat until `remaining` is zero and `failures` is empty. Retain old keys while old database backups still exist; rotation does not rewrite retained backup files. Store keys separately from the database and backups.

An encrypted environment variable can hold `vault://mount/path#field` or `vault://mount/path#field?version=3`. The server resolves a Vault KV v2 string field when freezing a run environment, then encrypts that frozen value normally. Configure `TESTIMPRINT_VAULT_ADDR` as an HTTPS origin and `TESTIMPRINT_VAULT_TOKEN`, optionally `TESTIMPRINT_VAULT_NAMESPACE`. The reference cannot choose a Vault server. Requests obey outbound address controls and timeouts; private Vault installations require the operator's private outbound allowance. Secret values never appear in API receipts. An unavailable Vault field prevents dispatch rather than substituting an empty credential.

## Online backups and restore drills

Configure an absolute, operator-owned `TESTIMPRINT_BACKUP_DIR` to enable the SQLite adapter. `sqlite3` must be installed (`TESTIMPRINT_SQLITE_BIN` can select an operator-controlled executable). SQLite `VACUUM INTO` produces a consistent live snapshot without resetting the source. TestImprint verifies a SHA-256 checksum, integrity and foreign keys. An isolated restore drill copies that snapshot to a disposable database, verifies table counts and integrity, and executes a rolled-back write probe. The live database is never restored by the drill.

Backup schedules can run every 15 minutes to seven days, with a drill on every backup. Backups contain the entire server database; storage paths and table counts are excluded from ordinary API responses. Restrict filesystem access, encrypt the backup volume, and maintain external retention/replication. Database snapshots reference artifact objects; copy and retain local/S3 artifact bytes separately and retain matching encryption keys. This feature does not claim cross-region backup replication or a full artifact restore. A failed drill is visible in its event history and is never labeled successful. Live restore remains a deliberate operator procedure after stopping writers and validating a copy.

## Regional synthetics, SLOs and maintenance

Create a paused journey from a real suite, an HTTP(S) target, and distinct registered private connectors representing your deployed regions. **Run journey now** dispatches real frozen suite Runs to those connectors. Enabling the policy repeats it every 5 minutes to one day. A region label describes the connector you deployed; TestImprint does not invent public cloud locations or provision remote probes.

Canonical finalized run verdicts determine success. Duration over the journey budget also fails a sample. An offline connector is recorded as unavailable, never passed. Availability over the configured rolling window drives error-budget burn rate and open/recovered SLO incidents. No finalized samples means unknown availability. Maintenance windows suppress new dispatches; existing observations remain immutable evidence. Existing normal run integrations can notify on actual failures; changing a remote issue's state never changes the canonical verdict.

## API entry points

All routes are under `/api/platform-ops`:

- `GET /capabilities`, `/options`, `/{git,fleet,backups,backup-policies,synthetics,incidents,maintenance}`, and corresponding record details.
- `POST /git`, `/git/:id/export`, `/git/:id/inspect`, `/git/:id/import`.
- `GET /outbox`; `POST /outbox/:id/replay`.
- `POST /fleet`, `/fleet/plan`, `/secrets/rotate`.
- `POST /backups`, `/backups/:id/drill`, `/backup-policies`.
- `POST /synthetics`, `/synthetics/:id/run`, `/synthetics/:id/maintenance`; `GET /synthetics/:id/slo`.
- `PATCH /policies/:id` requires the current record version and explicit enabled state.

Run `node --import tsx test/platform-ops.mjs` for disposable SQLite/Git/HTTP/backup fixtures. Tests never contact configured production services or mutate the user's database.
