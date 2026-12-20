# Versions and frozen runs

Flows, reusable fragments, and test cases keep a workspace-scoped definition history. Open **Version history** on a flow or test case to compare revisions and restore an earlier definition. Restoring appends a revision and requires write access; it does not rewrite earlier history. If another author has changed the definition, refresh before restoring.

## What a run executes

Dispatch saves the expanded flow steps, setup and cleanup, direct dependencies, fragments, network mocks, linked test-case definitions, and quality policy. It also saves the selected device configuration and an encrypted copy of the environment URL and variables. Editing any of these after dispatch does not alter a queued run. Retries use the same captured inputs.

The run detail page shows the captured flow revision, definition hash, composition, and device configuration. Test results retain the test-case definition that was executed. Historical rows that predate this feature have no recoverable past snapshot; a pending legacy run freezes its inputs when first claimed.

A new run launched from failure triage uses the current definition so it can verify a fix. Definition changes make reviewed plan and requirement evidence stale until the new scope is accepted and tested again. Restoring identical content retains the same content hash while recording its new revision provenance.

History views redact sensitive fields. Use secret environment variables for credentials rather than putting them directly in step definitions. Environment snapshots remain encrypted using the configured environment secret key; keep that key when restoring a database backup.

## API

`GET /api/definitions/{flow|test-case|fragment}/:id` lists up to 100 revisions and the latest version. `POST /api/definitions/{type}/:id/restore` accepts `{ "revisionId": "...", "expectedVersion": 4 }`. A concurrent edit returns `409`. Reads, restores, and referenced definitions are limited to the active workspace.
