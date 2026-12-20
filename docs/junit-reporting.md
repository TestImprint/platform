# JUnit XML, Pest and PHPUnit reports

JUnit XML is a result format. Java JUnit5, Pest and PHPUnit are test frameworks that can produce it. TestImprint imports outcomes and metadata from these reports; XML does not contain browser actions and is never converted into executable automation steps.

<!-- docs-screenshot:reporter-import -->
## Import from Settings

![Reporters import form showing Pest XML and fictional passed, failed and skipped results](/docs/images/reporter-import.png "Documentation demo captured 2026-11-18. 1 choose the report producer; 2 paste JUnit XML; 3 import the report; 4 review the preserved passed, failed and skipped outcomes. All records are fictional.")

Open **Settings → Reporters**, choose the framework that produced the report, and upload or paste its XML. Use a new report ID for each fresh CI execution; retries of the same upload retain that ID.
<!-- /docs-screenshot:reporter-import -->

## Import from the CLI

```sh
testimprint import junit.xml --framework junit --report-id build-123-java
testimprint import pest.xml --framework pest --report-id build-123-pest
testimprint import phpunit.xml --framework phpunit --report-id build-123-phpunit
cat junit.xml | testimprint import - --format junit --framework junit
testimprint import results.json --format json --framework custom
```

The CLI detects XML from its opening `<` and otherwise expects JSON. `--format junit|json` overrides detection. JSON uses the existing normalized `results[]` envelope; arbitrary native framework JSON is not automatically adapted. Both file and stdin input are bounded to 10 MiB. The CLI sends XML to the server’s shared strict parser, so CLI and dashboard imports follow the same rules.

Optional flags:

- `--suite <name>` groups the imported tests under a named TestImprint suite.
- `--env <label>` records the environment label.
- `--report-id <id>` identifies one execution/upload for idempotency.
- `--generation-id <id>` associates the report with an existing frozen automation export in the same workspace.

Without an explicit report ID, XML uses a content SHA-256 and normalized JSON uses a deterministic payload SHA-256. Uploading the same execution again can return its previous result. Reusing an explicit ID with changed payload must be treated as a conflict. Use a job/build identifier to distinguish fresh executions whose reports happen to contain identical outcomes and timings.

## Produce a report

Pest and PHPUnit expose a JUnit logger:

```sh
vendor/bin/pest --log-junit build/pest.xml
vendor/bin/phpunit --log-junit build/phpunit.xml
```

For Java JUnit5, Maven Surefire produces reports under `target/surefire-reports/`. Import the individual XML files with distinct report IDs per file, or use the generated project’s upload script. A Surefire filename is not an execution identifier by itself; include the CI build/job ID.

TestImprint’s generated automation projects include their framework dependencies, report configuration and a self-contained upload helper. Uploads can include the generation ID to connect external outcomes with the exact frozen definition that produced the code. Current code-generation capabilities and unsupported-action diagnostics are described by the automation export UI.

## Preserved information

The parser accepts a `<testsuite>` or `<testsuites>` root, including nested suites. It supports Java/JUnit, Maven Surefire, Pest and PHPUnit-compatible structures:

- Test name, suite hierarchy, classname, file, line and assertion count.
- Time values in seconds, converted to milliseconds internally.
- Passed, assertion failure, execution error, skipped and timed-out outcomes.
- Failure/error message, type and text/CDATA stack details.
- Test and suite stdout/stderr.
- Suite properties inherited by tests, plus test-specific properties. Exact duplicate name/value pairs are deduplicated; distinct values remain available.
- Explicit dataset attributes/properties and dataset names retained in the original testcase name. The importer does not guess a dataset by rewriting a description.
- Maven Surefire `flakyFailure`/`flakyError` and `rerunFailure`/`rerunError` extensions as attempt metadata. An eventual pass remains a pass with its previous unsuccessful attempts visible; retries do not fabricate extra run executions.

Stable test IDs use suite/class/file/name/dataset and an explicit framework unique ID when available. Changing duration or failure text does not change the test identity. Identical duplicate testcase identities receive an occurrence suffix in the hash so neither result is silently lost. TestImprint XML exports include `testimprint.testId` properties for roundtrip identity preservation.

A skipped external execution is represented as skipped in XML. It does not satisfy TestImprint’s canonical release/CI passing gate. Failure and infrastructure error remain distinct. Generated-code metadata such as `testimprint.flowId` and `testimprint.definitionHash` is retained as report metadata; it does not authorize a different workspace or alter the frozen run definition.

## Export a run or one suite batch

```sh
testimprint reports list
testimprint reports export --run RUN_ID --format junit --output junit.xml
testimprint reports batches SUITE_ID
testimprint reports export --suite SUITE_ID --batch BATCH_ID --output suite-junit.xml
testimprint reports export --run RUN_ID > junit.xml
```

Suite export requires an explicit execution/import batch. It never silently combines the suite’s historical runs. List the available batch IDs before exporting. A legacy run without a batch can still be exported individually.

Output defaults to stdout. File output refuses to overwrite an existing file unless `--force` is supplied. Counts are recomputed from the actual exported test outcomes, XML text/attributes are escaped, and unsupported XML control characters are replaced. TestImprint’s quality-gate outcome is included separately in export metadata so a functionally passed test with an unresolved quality gate is not mistaken for release-ready evidence.

The authenticated API exposes:

- `POST /api/import` with normalized JSON or `{format:"junit", xml, framework?, reportId?, suiteName?, environment?, browser?, targetUrl?, generationId?}`.
- `POST /api/import/junit` with the wrapper or raw XML and query metadata.
- `GET /api/reports/imports` for previous imports.
- `GET /api/reports/runs/:id/junit` for one run.
- `GET /api/reports/suites/:id/batches` for available batches.
- `GET /api/reports/suites/:id/junit?batchId=...` for an explicit batch.

## Parsing and evidence limits

The shared parser uses strict SAX XML processing. It never fetches a URL or filesystem path from XML. It rejects DTDs/entity declarations, unknown entities, processing instructions, malformed or duplicate attributes, illegal XML characters, contradictory nesting, negative/nonfinite time values, and unsupported document roots. The five standard entities and numeric character references are supported, as are namespaces and CDATA.

Limits are 10 MiB of input, 1000 tests, 16 element nesting levels, 100000 elements, 100 attributes per element, 100 user properties plus 16 bounded `testimprint.*` provenance properties per test and 20 MiB of normalized output. These limits also prevent a small suite property block from expanding into unbounded per-test metadata. Diagnostics and stdout/stderr are retained up to 32 KiB each; truncation adds a visible marker and report warning. Oversized reports or unsupported XML structures fail explicitly rather than becoming passing runs.

External report text and properties can contain application data or credentials. Ingestion applies the same server-side diagnostic/property redaction before persistence and public exports. The raw XML is not an executable test source.

Run parser/format regression coverage with:

```sh
node --import tsx test/junit-reports.mjs
```

## TypeScript SDK

```ts
import { TestImprintClient } from "@testimprint-dev/sdk";
import { readFile, writeFile } from "node:fs/promises";

const client = new TestImprintClient({ apiKey: process.env.TESTIMPRINT_API_KEY });
await client.imports.junit(await readFile("pest.xml", "utf8"), {
  framework: "pest",
  reportId: `build-${process.env.CI_JOB_ID}-pest`,
});
const imports = await client.reports.listImports();
const batches = await client.reports.batches("SUITE_ID");
const xml = await client.reports.suiteJUnit("SUITE_ID", batches.items[0].id);
await writeFile("suite-results.xml", xml);

```

### Automation exports from a source checkout

The following example requires the extended SDK built in the application workspace. Its automation export API is outside the public npm SDK.

```ts
import { TestImprintClient } from "@testimprint/sdk";
import { writeFile } from "node:fs/promises";

const client = new TestImprintClient({ apiKey: process.env.TESTIMPRINT_API_KEY });
const preview = await client.automation.preview("FLOW_ID", {
  target: "playwright-java-junit",
  targetUrl: "https://staging.example.com",
  buildTool: "maven",
});
if (preview.canExport) {
  const zip = await client.automation.bundle("FLOW_ID", {
    target: "playwright-java-junit",
    targetUrl: "https://staging.example.com",
    buildTool: "maven",
    generationId: preview.generationId,
    expectedDefinitionHash: preview.definitionHash,
  });
  await writeFile("automation.zip", zip); // Uint8Array, never decoded as text
}
```

The SDK enforces a 10 MiB XML and 32 MiB automation ZIP response limit. Its request timeout remains active while response bodies are read. Suite exports require an explicit batch ID, matching the CLI and API.

## Route a report to a project

In Settings, choose the TestImprint project before uploading XML. An API request may include `projectId` or `projectName`. A name ignores case. Unknown names fail the upload and never create a project.

When a project is given, the importer looks there first. It adopts a unique unassigned suite of the requested name or creates one in the requested project. Matched tests keep their history. Unassigned tests join the project and tests already in another project stay there. The response includes `placement.adoptedTests`, `placement.adoptedSuite` and `placement.testsInOtherProjects`.

Without a project, a unique suite still works. If multiple suites share the name, one unassigned match takes precedence. Otherwise the server returns 409 and asks you to choose a project. A retry with the same report ID must send the same destination and results.
