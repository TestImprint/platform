# @testimprint/cli

This package is the internal CLI workspace. Use [the public release](https://github.com/TestImprint/testimprint-javascript/tree/main/packages/cli) for external projects. Workspace selectors in this guide refer only to local builds.

## Install

Build the CLI from the root of your TestImprint checkout.

```bash
npm ci
npm run build --workspace @testimprint/cli
npm rebuild --workspace @testimprint/cli
npm exec -- testimprint --help
```

Install the public CLI globally with Node.js 22 or later.

```bash
npm install -g @testimprint-dev/cli
```

If you built the CLI in a checkout, use `npm exec -- testimprint` in place of `testimprint` in the examples below.

## Authentication

Generate an API key in **Settings → API Keys**, then:

```bash
testimprint login
# or
TESTIMPRINT_API_KEY=qvk_... testimprint whoami
```

The CLI stores credentials in `~/.testimprint/config.json` (chmod 600 on
POSIX). `TESTIMPRINT_API_KEY` and `TESTIMPRINT_API_URL` env vars override the
file - handy in CI.

## Commands

```text
testimprint login                            Log in with an API key
testimprint whoami                           Show user + active workspace
testimprint logout                           Remove the stored API key

testimprint flows list                       List flows
testimprint flows run <id> --env <name>      Dispatch a run
                       --url <url>          (or use an ad-hoc URL)
                       --browser <b>        chromium | firefox | webkit
                       --location <id>      Run on a private location
                       --wait               Block until terminal; non-zero on fail
                       --timeout <s>        Wait timeout (default 300s)

testimprint suites list                      List suites
testimprint suites run <id> [...same flags]  Dispatch every flow in the suite

testimprint runs list                        Recent runs
testimprint runs status <id>                 Inspect a single run (--json for raw)
testimprint runs watch <id> --timeout <s>    Poll until terminal; non-zero on fail

testimprint import <file|->                  Import normalized JSON or JUnit XML
                --format <junit|json>       Override automatic format detection
                --report-id <id>            Stable CI execution/report ID
                --generation-id <id>        Link a frozen generated project
                --framework <name>          Override framework
                --suite <name>              Group runs in a suite
                --env <label>               Environment label

testimprint reports list                     Imported report history
testimprint reports batches <suite-id>       Explicit suite execution batches
testimprint reports export --run <id>        JUnit XML to stdout
testimprint reports export --suite <id> --batch <id> --output junit.xml

testimprint env list                         Workspace environments
testimprint env get <name>                   Show variables (masked)
                  --reveal                  Decrypt secrets (owner only)
                  --shell                   Emit `export KEY=value` lines
                  --json                    Emit JSON
```

## CI examples

### GitHub Actions - fail the build on suite failure

```yaml
- uses: actions/checkout@v4
- uses: actions/setup-node@v4
  with:
    node-version: 22
- run: npm ci
- run: npm run build --workspace @testimprint/cli
- run: node packages/cli/dist/index.js suites run "$SUITE_ID" --env staging --wait
  env:
    SUITE_ID: ${{ vars.TESTIMPRINT_SUITE_ID }}
    TESTIMPRINT_API_KEY: ${{ secrets.TESTIMPRINT_API_KEY }}
    TESTIMPRINT_API_URL: https://qa.example.com
```

### Import Pest JUnit results into TestImprint

```bash
vendor/bin/pest --log-junit build/pest.xml
testimprint import build/pest.xml --framework pest --report-id build-123-pest
```

### Use environment variables from a TestImprint environment

```bash
eval "$(testimprint env get staging --shell --reveal)"
echo "Logging in as $TEST_USER_EMAIL against $TESTIMPRINT_BASE_URL"
```

## Sync cases and suites

Use a workspace API key with the `write` scope. Check the API URL before selecting a directory. The CLI sends matching file contents to that TestImprint instance for analysis in memory. Use a test directory that contains no credentials. The CLI skips symlinks, hidden entries and node_modules.

Preview changes first. An asterisk identifies each proposed action.

```sh
testimprint sync playwright --project checkout --dir tests --direction both
```

To apply, use the same arguments and the revision printed by the preview. Choose an output directory that does not yet exist, outside the input folder.

```sh
testimprint sync playwright --project checkout --dir tests --direction both --apply <revision> --output checkout-linked
```

Review the linked files and merge them into your project, keeping their TestImprint ID comments for the next sync. Existing test logic is preserved. New tests start skipped until implemented. Keep XML definitions separate from execution reports.

- Playwright matches `.spec` and `.test` files. Cypress matches `.cy` and `.spec` files. Both support JavaScript and TypeScript.
- Use `junit` or `xunit` for directories containing XML reports. Upload up to 50 files totaling 4 MiB.
- Omit `--dir` to generate new files. Keep the project name consistent across previews.
- Use `testimprint sync qase --project SHOP --direction pull` for a configured Qase project. Preview the same command with `push` or `both` to include outgoing writes. Apply using `--apply <revision>`. This uses the workspace connection.
- `pull` imports from the source. `push` exports to it. `both` accepts one-sided changes. Resolve conflicts and choose individual cases in the web app. Missing items stay untouched.
- Use `--json` for structured output. Preview output can contain case descriptions and steps. Treat it as private.

## Projects

List destinations with `testimprint projects list`. Use `--project <name-or-id>` on `flows list`, `suites list`, `runs list` or `import`. Use `TESTIMPRINT_PROJECT` for the default import destination.
