# Generate runnable automation projects

Open **Export automation** on a flow and choose a target. The dialog lists the workspace checks that require TestImprint, including any visual approval threshold and retry limit.

- Choose **Generate project preview** to check the full flow against the target. This is the default.
- Choose **Export compatible steps** to preview just the actions and assertions with your current settings. This selects **Export actions and assertions only** for you. Unsupported steps still block the export.
- Review **Project files**, **Manifest** and **Run & report**, then select **Download project ZIP**. Previewing a project never downloads it or changes the flow.

The preview captures the expanded flow, including setup, dependencies, fragments and teardown. Generated code runs in your project or CI environment and refers to environment variables by name. The ZIP excludes resolved secrets.

<!-- docs-screenshot:automation-export -->
## Review an export in the app

![Automation export dialog showing runtime options, explicit action-only mode, generated checkout steps and the ZIP download](/docs/images/automation-export.png "Documentation demo captured 2026-11-24. 1 choose the framework and runtime; 2 explicitly choose action-only export; 3 review the generated files and frozen steps; 4 download the reviewed project ZIP. This preview uses a fictional checkout flow and does not execute it.")

In this example the project includes actions and assertions only. TestImprint still applies the original workspace checks to imported results. Read the generated README, manifest and environment example before running the project.

## Available targets
<!-- /docs-screenshot:automation-export -->

| Target | Runtime | Included project |
| --- | --- | --- |
| Playwright TypeScript | Node 22+ | Playwright Test, bounded Draft 7 API schema checks, JUnit reporter |
| Playwright Java / JUnit Jupiter 6 | Java 17+, Maven or Gradle, Node 22+ for report tooling | Playwright Java, JUnit Jupiter, Gson, Maven/Gradle configuration |
| Pest browser | PHP 8.4+, Composer, Node 22+ | Pest 5, browser plugin, Playwright browser installation, remote HTTP client |
| Pest/Laravel HTTP API | PHP 8.4+, Composer, Node 22+ for report tooling | Standalone Pest and Illuminate HTTP client against remote endpoints |
| Appium TypeScript | Node 22+, an existing Appium 2/3 W3C endpoint and compatible Android/iOS device | Playwright Test report harness, typed native W3C commands, isolated HTTP API requests |

The HTTP API target uses a standalone client against remote endpoints. Java uses JUnit Jupiter 6. Exact dependency versions are pinned in each manifest and build file.

## Configure and run

1. Extract the ZIP into a new directory and read its README.
2. Copy `.env.example` to `.env`, then supply the required runtime values. Operating system environment variables take precedence. Source environment values are never bundled.
3. Install the project dependencies and matching browser listed in the generated README.
4. Run `npm test`. This starts the selected framework, writes JUnit XML, and annotates/redacts the report even when assertions fail.
5. Set `TESTIMPRINT_API_URL` and `TESTIMPRINT_API_KEY`, then run `npm run upload` to import the report.

Node is only a small process/report wrapper for PHP and Java projects; their assertions execute in the selected PHP or Java framework. The ZIP includes a GitHub Actions workflow, environment placeholders, report uploader, and dependency/configuration files. Review and commit dependency lockfiles when adopting the generated project.

Browser navigation origins use `TESTIMPRINT_BASE_URL`, retaining the recorded path/query/fragment. Absolute API URLs keep their recorded host; relative API URLs use the base URL. Browser and API cookie contexts are isolated. Cross-origin redirects are rejected. API steps require a successful 2xx response unless an explicit expected status is configured.

Captures use a runtime dictionary, so names such as `order-id`, `class`, and `1.capture` do not become invalid language identifiers. Marked input values, credential headers/query parameters, sensitive body fields, and source secret references become required environment placeholders. A marked structured request body may become one whole-body environment variable to preserve its JSON types. Ordinary nonsecret request body bytes are preserved.

Teardown steps are attempted after an action failure. Failures name the stable step ID and action without printing request bodies, captured values or credentials. Default projects disable screenshots, video and traces because those artifacts can contain secrets. The report annotator scrubs known secret values from diagnostic XML and deletes its temporary secret registry.

## Capability reports

Supported browser actions are navigation, click/check/uncheck, fill, select, key press, bounded wait, element capture, and supported element/URL assertions. Recorded `native_click`, `native_input`, and `native_keypress` browser aliases normalize to these actions while preserving step IDs. These aliases are distinct from native Appium mobile steps.

SOAP requests, XML assertions and XML body templates require the TestImprint runner. Export stops if it encounters these checks. Other API requests support status and JSON path/type/value assertions and captures. The TypeScript target additionally supports bounded Draft 7 schemas with local, nonrecursive references. Java/PHP schema assertions are explicitly rejected. Pest browser requires standard CSS selectors; Playwright-only selector engines are explicitly rejected.

Playwright TypeScript also exports typed branches, bounded loops, condition waits, isolated actors with publishes/barriers, named tabs/popups/iframe contexts, frozen checksummed uploads, text/JSON/CSV download checks, and network mock sequences with request assertions and exact counts. Frozen resources are included in `testimprint-resources.json`. Inbox adapters and PDF/ZIP/image download parsers remain explicit blocking capabilities. Java and Pest reject advanced/context/mock definitions that cannot be reproduced faithfully.

Appium TypeScript exports supported native tap/type/assert/capture, gestures, navigation, orientation, app lifecycle, context and alert steps, plus isolated HTTP API steps. Set `APPIUM_SERVER_URL` and `APPIUM_CAPABILITIES_JSON`; optional `APPIUM_USERNAME` and `APPIUM_ACCESS_KEY` supply transport authentication. The project starts a real W3C session and always attempts teardown and session deletion. It does not discover devices or provision hardware. Native quality/resilience/biometric commands and browser-emulation profiles are blocking capabilities for this target. Virtual WebAuthn and arbitrary JavaScript are not exported.

A project with blocking issues has no downloadable executable files. The generator never replaces an unknown action with a click or silently skips an assertion.

Platform visual approval, accessibility/performance budgets, quarantine and retry/flake policies cannot be reproduced by an external action-only project. Strict mode blocks such exports. An explicit action-only option permits the actions and displays an omission warning. Imported reports retain the original frozen policy; an absent required quality check cannot become green through the external report.

## Frozen identity and import

`testimprint.json` records the original flow ID, definition hash, optional revision and generation ID. JUnit test properties contain `testimprint.flowId`, `testimprint.definitionHash`, and the optional `testimprint.generationId`. Changing generated source does not change the recorded original identity; TestImprint can flag changed bundles when reports are imported.

Every local `npm test` invocation creates a fresh report identity. Retrying upload reuses that identity. CI uses workflow run, job, attempt and target, so identical results from separate executions are not accidentally deduplicated. The uploader sends only XML and metadata to the authenticated import API; XML does not create executable flow steps.

## Verification

`node --import tsx test/codegen-projects.mjs` checks all five projects, generated JS/PHP syntax, deterministic ZIP boundaries, unsupported features, frozen metadata, secret placeholders, and XML annotation/redaction.

`node --import tsx test/codegen-expanded.mjs` executes generated Playwright advanced/context/mock journeys and generated Appium native journeys against local browser and W3C protocol fixtures. It checks mock-count failures, native assertion failures and cleanup. It does not claim live Appium hardware or BrowserStack validation.

`CODEGEN_REQUIRE_RUNTIMES=1 node --import tsx test/codegen-runtimes.mjs` installs the exact pinned dependencies in disposable projects and executes real Playwright TypeScript, Playwright Java/JUnit, Pest browser, and Pest HTTP tests against an isolated local fixture. It checks delayed visibility, checkbox toggles, strict input assertions, API cookie isolation, failure on implicit HTTP 500, captures, cleanup and JUnit metadata. Strict mode fails when a required runtime is missing. Optional `CODEGEN_REQUIRE_GRADLE=1` also executes the Gradle build. Runtime/tool paths can be supplied with `CODEGEN_JAVA_HOME`, `CODEGEN_MAVEN_PATH`, `CODEGEN_GRADLE_PATH`, `CODEGEN_PHP_PATH`, and `CODEGEN_COMPOSER_PATH`; `CODEGEN_RUNTIME_CACHE` keeps a temporary dependency cache between runs.

Reference documentation: [Playwright Java](https://playwright.dev/java/docs/intro), [Playwright Test reporters](https://playwright.dev/docs/test-reporters), [JUnit 6.1.3](https://docs.junit.org/6.1.3/overview.html), [Pest installation](https://pestphp.com/docs/installation), [Pest browser testing](https://pestphp.com/docs/browser-testing), and [Laravel HTTP client](https://laravel.com/docs/13.x/http-client).
