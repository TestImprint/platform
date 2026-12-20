# Automation Studio

Open [Team tools → Automation Studio](/dashboard/studio?tab=automation) in your workspace. None of these tools starts a scheduler, connects to Git hosting, or contacts a provider on its own.

## Review a local repository

1. Choose **Repository sync → Local folder**. Enter a project name, select Playwright or Cypress, and choose a checkout directory. The folder picker includes Playwright `.spec` and `.test` files or Cypress `.cy` and `.spec` files with JavaScript or TypeScript extensions. It skips hidden directories and `node_modules`.
2. Review the file list. Use source files without secrets. **Preview test changes** sends the contents to this TestImprint server for static parsing. It runs no uploaded code. Each snapshot supports 50 files, 4 MiB of source and 1,000 suites and cases. Use distinct project names for separate directories.
3. Check added, changed and deleted tests. The first preview treats all detected tests as additions. **Save as baseline** replaces only the comparison point, storing test IDs, names, paths, digests and the optional commit ID. A stale review must be refreshed. Future comparisons use the same project, framework and relative file paths.
4. Choose **Review library sync** to inspect separate library changes. **Apply library updates** pulls eligible cases and suites through existing library sync. Missing, blocked and conflicting rows are skipped. Removing a test from source never deletes a library case. Use **Test cases → Sync** to review individual conflicts or export changes. Editing test logic can change the repository digest without changing any library metadata.

For repeatable snapshots, run the included helper from the root of a trusted local Git checkout and choose **Git snapshot**. Provide the framework, a stable project name and an optional repository-relative directory.

```sh
node /path/to/TestImprint/scripts/automation-snapshot.mjs playwright checkout-web tests > snapshot.json
```

The helper reads committed files at HEAD. It skips symlinks and submodules. The JSON contains source code, so keep it private and out of version control. A browser folder includes uncommitted edits and uses the folder as its path root. Use a consistent source and directory to avoid artificial additions and deletions.

Discovery tracks literal test declarations and hashes their source, including edits to the callback. Changes to separate helper files or setup hooks are outside this comparison. Dynamic tests may be skipped. Without stable sync metadata, a renamed or moved test can appear as a deletion and an addition.

## Create a mock API endpoint

Choose **API mocks**, enter a name, HTTP method, status code, delay and a synthetic JSON response. Click **Create mock**. Test the generated URL with **Test response** or call it from a test client with a workspace session or a run-scoped API key belonging to someone with Execute runs permission. Keep API keys in a secret store. The endpoint ignores request bodies and never forwards requests.

Endpoints support GET, POST, PUT, PATCH and DELETE. Status codes are 200–299 or 400–599. Use an empty response for 204 or 205. Responses are limited to 16,384 characters and encrypted at rest. Each workspace can have 25 active endpoints, with at most ten simultaneous delays per server process and up to three seconds per delay. Endpoints expire after 24 hours. **Remove** revokes a URL immediately for new requests. Expired records are purged when that workspace creates another endpoint.

## Compare contracts

Paste or upload two OpenAPI 3.x JSON documents. The baseline is the existing API. The candidate is its proposed replacement. **Compare contracts** reports added and removed operations, breaking request and response changes, and items requiring review. Check unrecognized or complex schema changes manually. Each document supports local references, up to 100 operations and 256 KiB. The comparison does not call the API or save the documents. See [Services laboratory](testing-services.md) for published contract versions and separate provider verification.

## Test email and SMS

Select an open inbox or create a temporary one for an hour. Use synthetic text and an expected six-digit code or HTTPS URL on a `.test` domain. **Simulate delivery** stores an encrypted test message and checks the first matching code or link against the exact expected value. Only that delivery can satisfy the check. TestImprint sends nothing and never opens the link.

Run-bound inboxes are excluded. For signed synthetic deliveries from your own test harness, use [the Services laboratory receiver](testing-services.md) and its run-bound wait controls. The Studio does not display receiver credentials or previously extracted values.

## Compare runs and explore dependencies

**Compare runs** lists the latest 200 finished attempts. Choose two of the same flow, such as staging and a sandbox. Compare status, HTTP codes and duration per step. Steps match by ID and occurrence, with an index fallback for missing IDs. Quality accounts for retries. Each timing belongs to the specific selected attempt. Check for browser or flow revision differences before attributing a change to the environment.

**Dependencies** starts from a saved flow. Follow an upstream or downstream flow to explore its direct links. The map also shows reusable fragments, service origins from API steps, suites and their datasets, and linked cases with live shared-step references. It omits request bodies, credentials, paths, query strings and dataset contents. Dynamic and relative API URLs share a generic label.

## Access and verification

| Action | Workspace permission |
| --- | --- |
| Compare contracts, browse runs or dependencies | Workspace read access |
| Review a repository, accept a baseline or apply library changes | Edit test cases and Edit suites |
| Create or remove mocks | Edit flows |
| Invoke mocks or simulate messages | Execute runs |
| Create an inbox | Manage quality |

Run `node --import tsx test/automation-studio.mjs` from the application checkout for a disposable Git and SQLite integration test. It uses synthetic fixtures and blocks outbound fetch calls.
