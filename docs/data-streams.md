# Database assertions and realtime conversations

Open **Platform Workbench → Database & realtime** to save encrypted connections, author checks and inspect execution evidence. Owners/admins manage connections; members author/run checks; viewers inspect results. The API lives at `/api/data-streams`, with SDK access through `dataStreams`.

## Database checks

SQLite fixtures must be regular files under `DATA_ASSERTION_ROOT` (default `var/test-databases`). Supply a relative path such as `shop.db`. The application's own database and paths escaping this root are rejected. The worker opens fixtures read-only in a bounded worker thread.

PostgreSQL uses a `postgresql://readonly:password@host:5432/shop` URL and explicit `tls` setting. URL query options/fragments are rejected. TLS verifies the certificate. Use a role with only the required SELECT grants. Each query runs on one connection inside `BEGIN READ ONLY` / `ROLLBACK`, with connection/query/statement timeouts. Private/reserved addresses require the operator's `ALLOW_PRIVATE_DATA_TARGETS=1` deployment setting. DNS is checked and connections use the resolved address.

Checks accept one SELECT with positional parameters (`?` for SQLite, `$1` for PostgreSQL). Comments, multiple statements, extensions, locking and known side-effect functions are rejected. PostgreSQL's read-only transaction additionally rejects writes attempted inside a function. Results are limited to 100 rows / 1 MiB; queries have a five-second budget. The validator is deliberately conservative.

```json
{
  "kind": "database",
  "connectionId": "saved-connection-id",
  "sql": "SELECT COUNT(*) AS total FROM orders WHERE status = ?",
  "parameters": ["paid"],
  "assertions": [{"source":"column","column":"total","operator":"gte","expected":1}],
  "waitMs": 5000,
  "intervalMs": 500
}
```

`column` observes the first row; `rowCount` observes returned row count. Operators: `equals`, `contains`, `exists`, `gte`, `lte`. Numeric comparison requires numbers. Safe PostgreSQL integers become numbers; unsafe integers remain strings. Eventual assertions repeat the actual query until observations match or the configured wait expires (maximum 30 seconds).

## Realtime checks

The editor includes templates for each protocol. Replace example targets and choose meaningful observations.

| Protocol | Execution |
| --- | --- |
| WebSocket | Text/JSON sends, ordered expectations, explicit disconnect/reconnect |
| SSE | HTTP event stream with event name, ID and parsed data |
| gRPC | Unary, server streaming, client streaming and bidirectional RPCs |
| GraphQL | `graphql-transport-ws` initialization, acknowledgement, subscription/completion |

WebSocket uses `ws:`/`wss:`; SSE/gRPC use `http:`/`https:`. URL schemes determine TLS. Authentication belongs in encrypted headers or GraphQL connection parameters, not URL credentials or credential query strings. Protobuf definitions must be self-contained without imports. Binary WebSocket frames and binary gRPC metadata are unsupported. gRPC frames use `requests`; actions contain receive expectations. GraphQL handles server ping/pong keepalives and reinitializes its subscription after an explicit reconnect.

Receive actions consume messages in order. JSON paths select observations. Aggregate assertions inspect `messageCount` or a selected `messageIndex`. At least one observation is required. Budgets: 64 KiB/frame, 100 messages, 60 seconds, 1 MiB SSE stream, 256 KiB saved definition. Redirects and reserved headers are rejected.

## Execution and evidence

Executions freeze the check and connection in an encrypted snapshot. Later edits cannot change a queued execution. Durable claims use a renewable 45-second lease, two concurrent jobs globally and one per workspace. Cancellation fences terminal writes and closes transports. Expired claims become errors; protocol side effects are never automatically replayed. Health & recovery offers workspace-scoped reconciliation.

Results retain actual comparisons, attempts, elapsed time and protocol events. Missing observations, unavailable connections, timeouts and interruptions cannot pass. Evidence masks credential fields, configured headers, PostgreSQL passwords and GraphQL connection parameters while preserving verdicts. Encrypted configuration and snapshots are excluded from API responses.

Run `npm run test:data-streams`. Additional actual PostgreSQL checks use `npm run test:quality-lab:postgres` with `QUALITY_LAB_POSTGRES_BIN` pointing to the binaries; `QUALITY_LAB_REQUIRE_POSTGRES=1` makes that runtime required.
