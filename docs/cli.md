# Command-line interface

`@testimprint-dev/cli` is the official command-line tool for TestImprint. Use it from CI to dispatch runs and import results, from your terminal to inspect runs, or as part of scripts that orchestrate larger test workflows.

## Install

If you have a TestImprint checkout, follow the build instructions in `packages/cli/README.md`. Use `npm exec -- testimprint` to run the CLI from that checkout.

Install the public CLI globally with Node.js 22 or later.

```bash
npm install -g @testimprint-dev/cli
```

Or install it as a project dependency.

```bash
npm install --save-dev @testimprint-dev/cli
npx testimprint --help
```

## Authentication

Generate an API key in **Settings → API Keys**, then:

```bash
testimprint login
# paste the qvk_... key when prompted
```

The CLI stores credentials in `~/.testimprint/config.json` with `chmod 600` on POSIX. For CI, skip the login command and pass the key via env:

```bash
export TESTIMPRINT_API_KEY=qvk_...
export TESTIMPRINT_API_URL=https://qa.example.com    # if self-hosting
testimprint whoami
```

`TESTIMPRINT_API_KEY` and `TESTIMPRINT_API_URL` always override the config file.

## Commands

### Auth

```text
testimprint login                   Authenticate (prompts for API key)
testimprint whoami                  Show user, workspace, role
testimprint logout                  Remove the stored API key
```

### Flows

```text
testimprint flows list              Tabular list
testimprint flows run <id>          Dispatch a run
  --env <name>                     Use a saved environment (by name or id)
  --url <url>                      Ad-hoc target URL (alternative to --env)
  --browser <name>                 chromium | firefox | webkit (default chromium)
  --location <id>                  Run on a private location
  --wait                           Wait for the quality verdict; non-zero exit on failure
  --timeout <seconds>              Wait timeout in seconds (default 300)
```

Examples:

```bash
testimprint flows run flow_123 --env staging --wait
testimprint flows run flow_123 --url https://feature-branch.example.com
```

### Suites

```text
testimprint suites list             Tabular list
testimprint suites run <id>         Dispatch every flow in the suite
  [same flags as flows run]      Plus --timeout default 600 (suites take longer)
```

Examples:

```bash
testimprint suites run smoke --env staging --wait
```

### Runs

```text
testimprint runs list               Recent runs
  --limit <n>                      Max results (default 20)
  --status <status>                Filter by status
  --flow <id>                      Filter by flow id
  --suite <id>                     Filter by suite id

testimprint runs status <id>        Show a single run
  --json                           Emit raw JSON

testimprint runs watch <id>         Wait for the quality verdict; non-zero on failure
  --timeout <seconds>              Wait timeout (default 300)
```

`flows run --wait`, `suites run --wait`, and `runs watch` wait for the server's canonical `qualityVerdict`, including automatic retries, quality finalization, and required visual approval. They exit successfully only when that verdict is `passed`. Required scan errors or missing performance evidence fail the gate, and quarantine does not turn a failure into a passing result.

In the 1.0 release candidate, a suite dispatch must return at least one distinct run ID and the requested suite ID. The timeout applies to the entire wait across all runs. Supply a positive whole number of seconds. A malformed verdict, a response for another run, or a result received after the deadline fails the wait. A passing verdict must have no failure reasons. The client checks the logical run and effective attempt IDs and still accepts valid retries. If a report ID is supplied for an import, the receipt must echo it.

The CLI prints the quality status, attempt count, and pending or failed check reasons. `runs status --json` exposes the full verdict, including `rootRunId` and `effectiveRunId`; execution `status` still describes the requested attempt. Required visual reviews can keep a wait pending until approved in the Quality Center. A wait timeout returns a non-zero exit status without cancelling the run or approving a review.

These commands require a server that returns `qualityVerdict`. They fail explicitly when paired with an older server rather than falling back to execution status. See [Runs](runs#release-gate) for the response contract.

### Import

```text
testimprint import <file|->         Import normalized JSON or JUnit XML
  --framework <name>               Override framework (junit | pest | phpunit | playwright | cypress | jest | mocha | vitest | custom)
  --format <junit|json>             Override automatic format detection
  --report-id <id>                  Stable CI upload identity
  --generation-id <id>              Link a frozen automation export
  --suite <name>                   Group runs under this suite
  --env <label>                    Environment label
```

Use `-` to read from stdin - perfect for piping reporter output:

```bash
cat normalized-results.json | testimprint import - --format json
testimprint import build/pest.xml --framework pest --report-id build-123-pest
```

### JUnit report export

```text
testimprint reports list                         Imported reports
testimprint reports batches <suite-id>           Available execution/import batches
testimprint reports export --run <id>             XML on stdout
testimprint reports export --suite <id> --batch <id> --output junit.xml
  --force                                      Replace an existing output file
```

Suite export requires an explicit batch; it never merges run history. JUnit XML preserves skipped/error outcomes and exposes the canonical quality status separately. See [JUnit reporting](junit-reporting).

### Environments

```text
testimprint env list                Workspace environments
testimprint env get <name>          Show variables (masked)
  --reveal                         Decrypt secrets (owner only)
  --shell                          Emit `export KEY=value` lines
  --json                           Emit JSON
```

The `--shell` mode is great for sourcing variables into a CI step:

```bash
eval "$(testimprint env get staging --shell)"
echo "Hitting $TESTIMPRINT_BASE_URL with $TEST_USER_EMAIL"
```

## CI recipes

### GitHub Actions - fail the build on suite failure

```yaml
name: Smoke
on: [push]
jobs:
  smoke:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/setup-node@v4
        with: { node-version: '20' }
      - run: npm install -g @testimprint-dev/cli
      - run: testimprint suites run $SUITE_ID --env staging --wait
        env:
          TESTIMPRINT_API_KEY: ${{ secrets.TESTIMPRINT_API_KEY }}
          TESTIMPRINT_API_URL: https://qa.example.com
          SUITE_ID: ${{ vars.TESTIMPRINT_SMOKE_SUITE }}
```

### Import Pest CI results

```yaml
- run: vendor/bin/pest --log-junit build/pest.xml
- run: testimprint import build/pest.xml --framework pest --suite "Pest CI" --report-id "$GITHUB_RUN_ID-$GITHUB_JOB"
  env:
    TESTIMPRINT_API_KEY: ${{ secrets.TESTIMPRINT_API_KEY }}
```

### Source secrets into a script

```bash
#!/usr/bin/env bash
eval "$(testimprint env get staging --shell --reveal)"
playwright test --base-url="$TESTIMPRINT_BASE_URL"
```

## Troubleshooting

- **`No API key configured`** - set `TESTIMPRINT_API_KEY` or run `testimprint login`.
- **`Environment "staging" not found`** - name must match exactly (case-sensitive). Run `testimprint env list` to see what's available.
- **Wait timeouts** - check for outstanding visual approvals, pending retries, or a slow runner before increasing `--timeout`. Default is 300s for `flows run --wait`, 600s for `suites run --wait`.
- **Permission errors** - check that the key belongs to the intended workspace and includes the required `read`, `write`, `run`, or `admin` scope. Owner-only operations still require an owner-issued session.

## Source

The CLI lives in `packages/cli` in the TestImprint monorepo. Its README has build instructions for a repository checkout.

## Project selection

Run `testimprint projects list` to find a project ID. The `flows list`, `suites list`, `runs list` and `import` commands accept `--project` with a name or ID. Import also reads `TESTIMPRINT_PROJECT`. A command flag takes precedence over the input file, which takes precedence over the environment.

```sh
testimprint projects list
testimprint import results.xml --project Checkout --suite Smoke --report-id "$CI_JOB_ID"
testimprint runs list --project Checkout
```
