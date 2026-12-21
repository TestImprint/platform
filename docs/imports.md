# Importing test results

Import normalized JSON or JUnit XML from Playwright, Java JUnit, Pest, PHPUnit and other compatible runners. TestImprint retains truthful outcomes, stable test identities, diagnostic steps and framework metadata without turning external reports into executable browser flows.

This is the fastest path to using TestImprint as the dashboard layer for an existing test suite.

## Authentication

Imports use a Bearer API key:

```http
POST /api/import HTTP/1.1
Authorization: Bearer qvk_...
Content-Type: application/json

{ "framework": "playwright", "results": [...] }
```

Generate a key in **Settings → API Keys** - see [Workspaces](workspaces).

## Payload shape

```jsonc
{
  // optional, defaults to "custom"
  "framework": "playwright" | "cypress" | "jest" | "mocha" | "vitest" | "custom" | "junit" | "pest" | "phpunit",

  // optional metadata applied to every imported run
  "environment": "ci",
  "browser": "chromium",
  "targetUrl": "https://staging.example.com",

  // optional - groups all imports under this suite (find-or-created by name)
  "suiteName": "Smoke tests",

  // required, max 1000 entries per request
  "results": [
    {
      "title": "checkout flow logs in",
      "file": "tests/checkout.spec.ts",     // optional
      "status": "passed" | "failed" | "error" | "skipped" | "timedOut",
      "duration": 4321,                     // ms
      "errorMessage": "Timeout 5000ms exceeded waiting for selector",
      "errorStack": "Error: Timeout...",
      "retries": 1,
      "steps": [
        {
          "title": "Open /login",            // shown in UI
          "action": "step",                  // any string
          "selector": "input#email",         // any selector or empty
          "status": "passed" | "failed" | "skipped" | "pending",
          "duration": 234,
          "errorMessage": "..."
        }
      ]
    }
  ]
}
```

## How import handles flows

Each test is matched by its stable external test ID and framework within the workspace. Missing IDs are derived from the test identity; testcase names, classnames, files and datasets are retained. A compatible legacy flow can be linked when importing its first stable ID.

Imported flows remain external report records. Their diagnostic steps are stored with the run, not published as replayable browser actions. Each execution has a frozen definition, report ID and batch ID. Passed, failed, error and skipped outcomes stay distinct; timed-out execution fails. Skipped tests do not satisfy a passing release gate.

Re-uploading the same report ID and payload returns the existing runs. A changed payload under the same ID conflicts. Use a new CI job/build report ID for a genuinely new execution. Suite exports select a specific batch rather than combining history.

See [JUnit, Pest and PHPUnit reports](junit-reporting) for XML limits, suite metadata, retry extensions, reporter commands, SDK examples and explicit run/batch export.

## Framework-specific reporters

### Playwright

Use the dedicated reporter at `testimprint-playwright`:

```ts
// playwright.config.ts
import { defineConfig } from '@playwright/test';

export default defineConfig({
  reporter: [
    ['list'],
    ['testimprint-playwright', {
      apiUrl: process.env.TESTIMPRINT_API_URL,
      apiKey: process.env.TESTIMPRINT_API_KEY,
      suiteName: 'E2E tests',
    }],
  ],
});
```

The reporter buffers test results during the run and ships them to `/api/import` in one batch when the run finishes.

### Cypress, Jest, Mocha, Vitest, custom

There's no dedicated reporter for these yet, but the import endpoint accepts any JSON that conforms to the schema above. The simplest pattern: have your test runner emit the framework's native JSON, transform it to TestImprint's shape, and POST.

Or pipe via the CLI - it accepts file or stdin:

```bash
cypress run --reporter json --reporter-options "output=results.json"
testimprint import results.json --framework cypress --suite "Cypress E2E"
```

Make sure your `results.json` matches TestImprint's shape (you may need a small adapter script).

## Using the CLI

The `testimprint import` command is the recommended path for CI:

```bash
# from a file
testimprint import path/to/results.json

# from stdin
my-test-runner --json | testimprint import -

# override fields
testimprint import results.json --framework playwright --suite "Smoke" --env ci
```

CLI flags override the corresponding fields in the JSON, useful for tagging environment / suite without modifying the test runner.

## Limits and edge cases

- **Maximum 1000 results per request** - paginate by calling the endpoint multiple times if you need more.
- **Test status mapping** - `skipped` remains skipped and does not satisfy a passing release gate. `timedOut` becomes failed. Passed, failed, and error outcomes remain distinct.
- **Empty reports** return HTTP 400 for an empty JSON results array or a JUnit file without test cases. No suite or report is saved. You can retry a corrected submission with the same report ID.
- **Saved snapshots** have a combined 128 MiB limit per import. Each stored copy counts its UTF-8 bytes, including run execution definitions, environment snapshots and test case result snapshots. If the import exceeds the limit, the API rolls it back and returns HTTP 413. Split the report into smaller batches with distinct report IDs.
- **Busy database** — if another import holds the writer too long or a long import would delay job heartbeats, the API returns HTTP 503 without saving partial data. Retry the same payload and report ID after the running jobs or imports finish.
- **`steps` is optional** - if absent, no step results are created for passing tests; failing tests get a synthetic single step with the error message so the run page isn't empty.

## API

- `POST /api/import` - bulk import test results

See [API reference](api-reference) for full schema.

### Pest, PHPUnit and Java JUnit

Export JUnit XML with the framework's standard reporter, then import it directly:

```sh
vendor/bin/pest --log-junit build/pest.xml
testimprint import build/pest.xml --framework pest --report-id build-123-pest
testimprint import target/surefire-reports/TEST-CheckoutTest.xml --framework junit --report-id build-123-java-checkout
```

Settings → Reporters includes setup options, import history and explicit-batch XML export. Automation code generation supports reviewed TypeScript, Java JUnit and Pest projects; see [Automation code generation](automation-codegen).
