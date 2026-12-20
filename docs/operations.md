# Operations

The bundled deployment runs one API, local workers, and SQLite on a single host. Keep the database, screenshots, and snapshots on persistent volumes. Redis is optional for shared one-use authentication handoffs; the database is the durable source of queued jobs.

## Health and workers

- `GET /healthz` checks that the HTTP process responds.
- `GET /readyz` checks database access, the database queue, and Redis when configured. The container healthcheck uses this endpoint.
- `GET /metrics` exposes Prometheus counters. Set `METRICS_TOKEN` to require bearer authentication.
- `RUN_WORKER_CONCURRENCY` defaults to 2 and is bounded to 1–32 active claims across consumers using the same database.
- Workers renew 45-second leases every 10 seconds. An expired execution is replayed with partial results cleared, up to three dispatches. A crash during quality finalization fails closed as an error.
- `RUN_WORKER_DRAIN_MS` defaults to 20000. Shutdown stops claiming jobs, waits for active work, then stops remaining workers; expired claims can be recovered on restart. Compose allows 90 seconds for this process.

Use `npm run test:queue` for isolated crash/recovery checks. `npm run test:runtime` creates a temporary database and artifact directories, starts its own API and local fixture, and verifies browser execution, scheduling, private connectors, and shutdown. It never uses your configured application database. The default browser is Chromium; CI sets `SMOKE_BROWSERS=chromium,firefox,webkit` inside the production image. `node test/container-version.mjs` verifies that the Docker browser image matches the exact locked Playwright package.

## Back up the bundled local volumes

For live database snapshots and scheduled isolated integrity/foreign-key/row-count restore drills, configure the [online backup adapter](./platform-ops.md#online-backups-and-restore-drills). Database snapshots do not include local/S3 artifact bytes; the complete cold-backup procedure below remains useful for recovering all volumes together. Retain all encryption key versions needed by retained backups.

The following commands use the standard local Compose volumes. Stop other processes writing to these volumes. Use the same Compose project name and configuration you used to start the app. Run this block in a subshell so it restarts the app when the copy ends.

```sh
(
set -eu
umask 077
backup_dir="./backups/$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$backup_dir"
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

Only use a backup that printed its completion message. Move the archives to protected storage and store `keys.tar` separately. If you supply keys yourself, retain the exact keys and other `.env` settings in a separate secret store. The data archive excludes external storage such as S3. Back up those objects separately. Treat every archive as sensitive.

## Rehearse a restore into fresh volumes

Use an isolated machine with outbound access to external integrations blocked. Use the matching source revision and trusted archives. Replace the timestamp below. Choose a **new** project name with empty volumes and an unused port. Restore manually configured keys before starting the app. The commands below assume the default local volume paths.

```sh
(
set -eu
backup_dir="./backups/REPLACE_WITH_BACKUP_TIMESTAMP"
export COMPOSE_PROJECT_NAME=testimprint-restore APP_PORT=3002
export PUBLIC_APP_URL=http://localhost:3002
export SUITE_SCHEDULER_DISABLED=1 RUN_QUEUE_WORKER_DISABLED=1
docker compose build app
for archive in data keys; do
  docker compose run --rm --no-deps -T --entrypoint tar app \
    -C /data -xpf - --no-same-owner < "$backup_dir/$archive.tar"
done
docker compose up -d --no-build --wait
)
```

This rehearsal disables scheduling and queue workers. Confirm `http://localhost:3002/readyz` is healthy. Sign in and inspect run history, artifacts and encrypted environment values. When finished, stop the rehearsal with `docker compose -p testimprint-restore down`. Retire the restored copies securely.

## Monitor execution health

Scrape `/metrics` using a dedicated `METRICS_TOKEN`. Alert if `testimprint_queue_readable` is zero or if `/readyz` fails. Check the database volume and connectivity first. Unavailable counts are omitted.

Watch `testimprint_queue_pending` alongside `testimprint_queue_oldest_seconds` and `testimprint_worker_active_leases`. A growing queue with no live workers calls for checking worker startup and capacity. If `testimprint_worker_expired_leases` stays positive for more than two watchdog cycles, inspect worker logs and the Failures inbox before resubmitting work. A worker that stops before it records a step can still produce a terminal error with a link to the affected test.

For a support request, include the build identifier, time zone, redacted health output, affected run IDs and the time of the last verified recovery. Remove credentials, environment values, request bodies, personal information and raw screenshots. Keep backup archives and private keys off support channels.
