# TestImprint CI Quality Gate (example)

A small end-to-end script that uses [`@testimprint/sdk`](../../packages/sdk) to
dispatch a saved suite, stream per-run progress to stdout, print a
PR-comment-ready markdown summary, and exit non-zero if any run didn't pass.

This is the canonical CI integration pattern.

## What it shows

- Resolving an environment by its `name` slug instead of an opaque id.
- Dispatching a suite (every flow runs in parallel).
- Polling each run with `client.runs.waitFor()` and streaming status changes.
- Surfacing a `TestImprintError` with HTTP status + parsed body on failure.
- Markdown output ready to paste into a GitHub PR comment.

## Run it

From the repo root, install dependencies and run:

```bash
cd examples/ci-quality-gate
npm install
TESTIMPRINT_API_KEY=qvk_...           \
TESTIMPRINT_SUITE_ID=cmoiq...         \
TESTIMPRINT_ENV=staging               \
npm start
```

Output (truncated):

```text
▸ Authenticated as you@example.com in workspace "Acme"
▸ Targeting environment staging (https://staging.example.com)
▸ Dispatching suite "Smoke" with 4 flow(s)
  [1/4] Login: passed
  [2/4] Checkout: passed
  [3/4] Profile: failed
  [4/4] Search: passed

═══════════════════════════════════════════════════════════
 TestImprint CI Gate — Smoke @ staging
═══════════════════════════════════════════════════════════

Wall-clock: 38.2s
Passed:     3
Failed:     1

```markdown
| Status | Flow | Duration | Run |
|--------|------|----------|-----|
| ✅ passed | Login | 6122ms | `cmoiqxxx` |
| ✅ passed | Checkout | 9844ms | `cmoiqyyy` |
| ❌ failed | Profile | 12009ms | `cmoiqzzz` |
| ✅ passed | Search | 3220ms | `cmoiqaaa` |
```

Exit code: 1 (one or more flows failed).
```

## In GitHub Actions

```yaml
- uses: actions/setup-node@v4
  with: { node-version: 20 }
- run: npm ci
  working-directory: examples/ci-quality-gate
- run: npm start
  working-directory: examples/ci-quality-gate
  env:
    TESTIMPRINT_API_KEY: ${{ secrets.TESTIMPRINT_API_KEY }}
    TESTIMPRINT_SUITE_ID: ${{ vars.TESTIMPRINT_SMOKE_SUITE }}
    TESTIMPRINT_ENV: staging
```

A failing run fails the workflow step. Pipe stdout into a PR comment for an
inline summary.
