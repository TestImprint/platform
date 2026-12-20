# testimprint-playwright

Send Playwright results to TestImprint. A test that fails once and passes on retry produces one passing result with the failed attempt in its history. Playwright projects and `repeatEach` executions stay distinct.

## Start locally

Use Node.js 22 or later in a Playwright Test project.

```sh
npm install --save-dev testimprint-playwright
```

Add the reporter to `playwright.config.ts`. Use preview mode while evaluating it. This works without a TestImprint account, API key or outbound request from the reporter.

```ts
import { defineConfig } from "@playwright/test";
import type { TestImprintReporterOptions } from "testimprint-playwright";

const options: TestImprintReporterOptions = {
  debug: true,
  suiteName: "Checkout",
};

export default defineConfig({
  reporter: [["list"], ["testimprint-playwright", options]],
});
```

Run `npx playwright test`. For a suite with one pass and one failure the reporter prints `[testimprint] Local preview — 1 passed, 1 failed. Nothing uploaded.` The order of the counts can vary.

## Upload from CI

1. Create a key under **Settings → API Keys** with the **run** scope. The key owner needs permission to execute runs and write flows, plus permission to write suites when using `suiteName`.
2. Store the key in your CI secret manager as `TESTIMPRINT_API_KEY`. Provide it only to trusted jobs. Set `TESTIMPRINT_API_URL` to `https://app.testimprint.com` for an approved Cloud workspace or your own TestImprint origin.
3. Change the options to `{ suiteName: "Checkout", failOnError: true }` and run `npx playwright test`. Check the imported runs in your workspace. A test failure and a reporting error are separate outcomes.

### Options

Explicit options take precedence over environment variables.

| Option | Environment variable | Behavior |
| --- | --- | --- |
| `apiUrl` | `TESTIMPRINT_API_URL` | Server origin. Defaults to `http://localhost:3001`. A full URL ending in `/api/import` also works. Use HTTPS for remote servers. |
| `apiKey` | `TESTIMPRINT_API_KEY` | Required for upload. Prefer the environment variable. |
| `testimprintProject` | `TESTIMPRINT_PROJECT` | Existing TestImprint project ID or name, up to 100 characters. This is independent of Playwright’s browser projects. |
| `suiteName` | `TESTIMPRINT_SUITE` | Group results under a named suite. TestImprint creates it when missing. |
| `environment` | `TESTIMPRINT_ENV` | Run label, such as `staging`. Defaults to `NODE_ENV` or `ci`. |
| `reportId` | `TESTIMPRINT_REPORT_ID` | Unique ID per execution and shard. Generated once per reporter instance by default. |
| `failOnError` | — | Set to `true` to fail an otherwise passing Playwright run on a reporting error. The default logs an error and preserves the run status. |
| `includeDiagnostics` | — | Defaults to `true`. Disable to omit step details, error messages and stacks. |
| `debug` | — | Set to `true` for a local summary with no upload. Defaults to `false`. |

## Result identity and retries

The reporter uses Playwright’s [test ID](https://playwright.dev/docs/api/class-testcase#test-case-id), project, repeat index and destination to identify a test. Keep the destination string consistent between runs. Switching between a project ID and its name changes the test identity. If separate repositories reuse the same test paths, names and Playwright projects, assign different TestImprint projects.

The highest retry index determines the final observed status and duration. Earlier attempts retain their status and duration. Interruptions become errors. Timed-out attempts are labeled as timeouts in retry history. The history format has no skipped attempt status, so a skip is represented by the final result when applicable. Expected failures retain their observed status.

For transport failures and HTTP 408, 500, 502, 503 or 504, the reporter retries once with the identical body and ID. Each request times out after 30 seconds. Replaying an identical report with the same ID returns the existing import. Different content with that ID causes an HTTP 409 conflict. Choose a new ID when rerunning tests, even on the same commit. Custom IDs accept 1–200 ASCII letters, digits and `._:/-`.

## Data and limits

Each result includes the title, file relative to the Playwright root, line, project label when available, duration, outcome and retry count. Diagnostic mode includes top-level `test.step` and `expect` details from the final attempt, plus available error messages and final error stack. Titles, messages and stacks may contain sensitive values or absolute paths. Review test data and disable diagnostics when needed. The reporter does not upload traces, screenshots or video.

Cloud accepts up to 1,000 tests, 10 MiB of JSON and 20,000 imported steps per report. Each result counts as at least one imported step. The reporter limits each test to 500 diagnostic steps and 100 attempts. It rejects oversized reports before upload. Split larger suites with [Playwright sharding](https://playwright.dev/docs/test-sharding) and use a distinct report ID for each shard, or omit diagnostics to reduce size. Text fields are clipped at their UTF-8 byte limits.

## Development

From the JavaScript repository root, run `npm ci`, then `npm test --workspace testimprint-playwright`. The tests use mocked responses and a loopback HTTP server. A Playwright fixture exercises retries across two projects without launching browsers.

## License

[MIT](LICENSE)
