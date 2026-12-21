# Operations

The bundled deployment runs one API, local workers, and SQLite on a single host. Keep the database, screenshots, and snapshots on persistent volumes. Redis is optional for shared one-use authentication handoffs; the database is the durable source of queued jobs.

## SQLite concurrency

Each runtime client queues queries on a single SQLite connection by default. Report imports use a dedicated single connection so API reads and readiness checks can continue during the import. This connection holds changed pages in memory until commit. The API and workers preserve an explicit `connection_limit` in the database URL. For Compose, check `TESTIMPRINT_DATABASE_URL` if an existing override sets a higher limit. Keep the original file path and volume when changing pool settings.

SQLite allows one writer at a time across all workspaces. Imports can wait up to 15 seconds for another import. An import can use up to 120 seconds when no jobs hold leases. With active leases, the write transaction gets 75% of SQLite’s busy timeout, capped at 10 seconds, to leave time for job heartbeats. Exceeding the queue wait or the shorter transaction limit returns HTTP 503 without saving partial data. Retry the same report and ID after running jobs or imports finish.

Review the application logs alongside readiness. A healthy HTTP response alone cannot rule out errors in scheduled maintenance, lease cleanup or queue polling. Investigate socket timeouts and worker errors before promotion.

## Health and workers

- `GET /healthz` checks that the HTTP process responds.
- `GET /readyz` checks database access, the database queue, and Redis when configured. The container healthcheck uses this endpoint.
- `GET /metrics` exposes Prometheus counters. Set `METRICS_TOKEN` to require bearer authentication.
- `RUN_WORKER_CONCURRENCY` defaults to 2 and is bounded to 1–32 active claims across consumers using the same database.
- Workers renew 45-second leases every 10 seconds. An expired execution is replayed with partial results cleared, up to three dispatches. A crash during quality finalization fails closed as an error.
- `RUN_WORKER_DRAIN_MS` defaults to 20000. Shutdown stops claiming jobs, waits for active work, then stops remaining workers; expired claims can be recovered on restart. Compose allows 90 seconds for this process.

Use `npm run test:queue` for isolated crash/recovery checks. `npm run test:runtime` creates a temporary database and artifact directories, starts its own API and local fixture, and verifies browser execution, scheduling, private connectors, and shutdown. It never uses your configured application database. The default browser is Chromium. `node test/container-version.mjs` verifies that the Docker browser image matches the exact locked Playwright package.

## Back up the bundled local volumes

For live database snapshots and scheduled isolated integrity/foreign-key/row-count restore drills, configure the [online backup adapter](./platform-ops.md#online-backups-and-restore-drills). Database snapshots do not include local/S3 artifact bytes; the complete cold-backup procedure below remains useful for recovering all volumes together. Retain all encryption key versions needed by retained backups.

Run the commands below in a clean Git checkout of the deployed revision. If you installed from a release archive, use a separate checkout of its verified tag and supply the original Compose project name and configuration. The commands use the standard local Compose volumes. Stop other processes writing to these volumes. Use the same Compose project name and configuration you used to start the app. Run this block in a subshell so it restarts the app when the copy ends.

```sh
(
set -eu
umask 077
backup_dir="./backups/$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p ./backups
mkdir "$backup_dir"
git rev-parse HEAD > "$backup_dir/revision"
docker compose stop --timeout 90 app
trap 'docker compose start app' EXIT
docker compose run --rm --no-deps -T --entrypoint tar app \
  -C /data -cf - database screenshots snapshots mobile-apps git-definitions \
  > "$backup_dir/data.tar"
docker compose run --rm --no-deps -T --entrypoint tar app \
  -C /data -cf - secrets > "$backup_dir/keys.tar"
tar -tf "$backup_dir/data.tar" >/dev/null
tar -tf "$backup_dir/keys.tar" >/dev/null
echo "Completed backup in $backup_dir"
)
```

Only use a backup that printed its completion message. Keep the recorded revision with the archives. It must match the running app, so take the backup before changing code. Move the archives to protected storage and store `keys.tar` separately. If you supply keys yourself, retain the exact keys and other `.env` settings in a separate secret store. The data archive excludes external storage such as S3. Back up those objects separately. Treat every archive as sensitive.

## Rehearse a restore into fresh volumes

Use an isolated machine with outbound access to external integrations blocked. Use the matching source revision and trusted archives. Replace the timestamp below. For an older backup without a `revision` file, obtain the exact commit from your deployment record and save its full hash in that file on your rehearsal copy. Choose a **new** project name with empty volumes and an unused port. Restore manually configured keys before starting the app. The commands below assume the default local volume paths.

```sh
(
set -eu
backup_dir="./backups/REPLACE_WITH_BACKUP_TIMESTAMP"
test "$(git rev-parse HEAD)" = "$(cat "$backup_dir/revision")"
export COMPOSE_PROJECT_NAME=testimprint-restore APP_PORT=3002
export PUBLIC_APP_URL=http://localhost:3002
export TESTIMPRINT_RESTORE_MODE=1
docker compose build app
for archive in data keys; do
  docker compose run --rm --no-deps -T --entrypoint tar app \
    -C /data -xpf - --no-same-owner < "$backup_dir/$archive.tar"
done
docker compose up -d --no-build --wait
)
```

Starting with RC9, `TESTIMPRINT_RESTORE_MODE=1` keeps the self-hosted API available without starting queue workers, schedulers, the health watchdog or artifact retention. Check the startup log for `Restore rehearsal mode active` and confirm `http://localhost:3002/readyz` is healthy. Sign in and inspect run history, artifacts and encrypted environment values. Migrations and interactive writes are still possible. Keep the copy isolated and avoid submitting work or connecting external workers. Use the same flag whenever you recreate the rehearsal container. When finished, stop it with `docker compose -p testimprint-restore down` and retire the restored copies securely. Leave the flag unset on the live instance.

For an earlier revision that lacks this switch, keep the rehearsal offline and set the individual worker switches in the isolated copy's `.env` before startup. Set `SUITE_SCHEDULER_DISABLED`, `RUN_QUEUE_WORKER_DISABLED`, `SECURITY_SCAN_SCHEDULER_DISABLED`, `QUALITY_LAB_WORKER_DISABLED`, `DATA_STREAM_WORKER_DISABLED`, `HEALTH_TICK_DISABLED` and `ARTIFACT_RETENTION_DISABLED` to `1`. Check that the restored revision forwards each applicable switch to the app container.

## Upgrade and roll back

1. Schedule a maintenance window. Stop new work, pause schedules and let active runs finish. Record the current Compose project name, configuration and Git revision. Keep traffic blocked until verification is complete.
2. Back up the original installation and rehearse a restore as described above. The backup command restarts the app, so keep writes paused. Test the reviewed update on the restored copy first.
3. On the original host, stop the app with `docker compose stop --timeout 90 app`. Check out the reviewed revision. Keep the same project name and configuration. Run `docker compose up -d --build --wait` to apply migrations. Check readiness, sign-in, a recent run, its artifacts and an encrypted value before admitting users.
4. If verification fails, stop the updated app and preserve its volumes for investigation. Use a fresh project to restore the **pre-upgrade** revision, data and keys together. Never start the old code against migrated volumes. Verify the isolated copy, then recreate the service with the original public URL and worker settings before switching traffic. Keep only one installation active. Changes after the recovery point need reconciliation.

## Collect a support report

From a clean checkout matching the running app, use Node.js 22 and Git. Change the URL for a different port or a trusted HTTPS host. Use an origin without a path, query string or credentials. The build label comes from your checkout. Confirm it matches the deployment.

```sh
(
set -eu
umask 077
mkdir -p build
report_dir=$(mktemp -d ./build/support.XXXXXXXX)
build="$(node -p 'require("./package.json").version')-$(git rev-parse --short=7 HEAD)"
echo "Report path $report_dir/support.json"
node scripts/support-bundle.mjs http://127.0.0.1:3001 "$build" "$report_dir/support.json"
)
```

The helper reads only health and readiness. It writes a local report with status codes, uptime and service checks. It omits hostnames, credentials, raw responses and logs. Exit code 1 means a check needs attention. Exit code 2 means the arguments or output path need correction. Check the URL, certificate trust and service status before retrying. Inspect the file before sharing it. The helper never uploads it.

## Monitor execution health

Scrape `/metrics` using a dedicated `METRICS_TOKEN`. Alert if `testimprint_queue_readable` is zero or if `/readyz` fails. Check the database volume and connectivity first. Unavailable counts are omitted.

Watch `testimprint_queue_pending` alongside `testimprint_queue_oldest_seconds` and `testimprint_worker_active_leases`. A growing queue with no live workers calls for checking worker startup and capacity. If `testimprint_worker_expired_leases` stays positive for more than two watchdog cycles, inspect worker logs and the Failures inbox before resubmitting work. A worker that stops before it records a step can still produce a terminal error with a link to the affected test.

For a support request, include the build identifier, time zone, redacted health output, affected run IDs and the time of the last verified recovery. Remove credentials, environment values, request bodies, personal information and raw screenshots. Keep backup archives and private keys off support channels.
