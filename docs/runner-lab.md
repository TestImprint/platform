# Runner Lab

Testing Lab → Runner contains visual journeys, upload fixtures, HAR replay, and permission matrices. Open a flow’s Steps editor, change its action to **advanced**, and choose a command. Advanced blocks execute on cloud browser workers. Dispatch rejects advanced plans for private locations and native/device runners until those runners implement the same contract.

## Conditions and bounded execution

Conditions inspect either a runtime variable (`equals`, `notEquals`, `contains`, `exists`) or a browser element (`visible`, `hidden`, `exists`, `textEquals`, `textContains`). Selectors and comparison strings accept `{{VARIABLE}}` references. Conditions never evaluate arbitrary code.

- **If / else** runs the selected child list.
- **Bounded loop** repeats while its condition matches. It fails if the condition remains true at the chosen limit, rather than reporting a partial loop as passing. The limit is 1–50 iterations.
- **Wait for condition** polls until the condition matches or a timeout expires. Timeouts are at most 60 seconds.

Plans support eight nesting levels, 250 blocks in a definition, and 500 executed children per top-level advanced step. Each parent keeps its original frozen step index. `StepResult.advancedResult` contains the selected branch, loop count, and child paths, statuses and timing. Failed blocks are not retried by selector healing.

A branch’s serialized shape is:

```json
{
  "action": "advanced",
  "advanced": {
    "kind": "branch",
    "condition": { "source": "variable", "name": "ROLE", "operator": "equals", "expected": "admin" },
    "thenSteps": [{ "id": "open-admin", "action": "click", "selector": "#admin", "tag_name": "button", "timestamp": 0, "url": "https://app.example", "source": "editor" }],
    "elseSteps": []
  }
}
```

Nested children support typed browser, API and advanced actions. Native actions and arbitrary JavaScript children are rejected.

## Uploads and download contents

Save an upload fixture in Testing Lab, then select it in an **Upload fixture** block with a file input selector. Fixtures accept a safe file name, MIME type, and bytes up to 5MB. Dispatch captures the bytes, size and SHA-256 in the immutable run definition. Archiving a fixture or editing the live flow does not change queued runs. A run can capture at most 20MB of fixture bytes. The runner never reads an arbitrary user-specified filesystem path or fetches a remote fixture URL.

**Download content check** clicks its trigger after registering the download listener. It streams at most the configured limit, up to 10MB, and cancels oversized or stalled downloads. Supported checks are:

| Format | Assertions |
| --- | --- |
| Any bytes | Exact suggested file name and SHA-256 |
| Text | Contains expected text |
| JSON | JSON path equals an expected value |
| CSV | Exact headers and number of data rows; quoted fields/newlines are parsed |
| PDF | Page count and extracted text contains; up to 500 pages |
| PNG | Valid decoded image and exact width/height; up to 16 million pixels |
| ZIP | Required entry names and entry text contains; at most 100 entries and 25MB total expansion |

PDF decoding runs in a separate worker with a 15-second and memory limit, with external resources disabled. ZIP checks do not extract files; encrypted, ZIP64, multi-disk, symlink, traversal and corrupt entries fail explicitly. Download evidence contains sizes, checksums and assertion outcomes, rather than file contents. Temporary downloads are removed after the check.

For example, the download command’s configuration can contain:

```json
{
  "kind": "downloadCheck",
  "expectedName": "invoice.pdf",
  "maxBytes": 5242880,
  "pdf": { "pageCount": 1, "containsText": "Total paid" }
}
```

Other format-specific properties are `json: {path, equals}`, `csv: {headers?, rowCount?}`, `image: {format: "png", width?, height?}`, and `zip: {entries?, contains?: [{entry, text}], maxUncompressedBytes?}`. The selector lives on the parent step.

## Isolated actors

An **Isolated actors** block runs two to four lanes concurrently. Each lane gets its own BrowserContext, cookies, local storage and runtime variables. Actor contexts retain the run’s viewport/device options, and intentionally start without the parent’s stored login session. Add login/API setup actions in each lane when testing different users.

Use **Actor barrier** with the same name in every lane to wait for all actors. Barrier names must be unique within a lane; a missing participant fails after the timeout. Use **Publish shared variable** to expose a captured value under a shared name. Published values are secret by default and are available to subsequent child actions or conditional waits in other lanes. They are not written to the child result report.

The actor group has a maximum timeout of 120 seconds. A failed or aborted lane cancels the other lanes, breaks pending barriers, and closes all contexts before the parent completes. Nested actor groups are unsupported. Network response sequences and counts are shared across actor contexts; use barriers when request order matters.

## Stateful network replay and request assertions

Flow composition’s network mocks support existing static responses plus response sequences, GraphQL operation matching, exact request counts, and request header/body assertions:

```json
[
  {
    "id": "orders",
    "url": "**/api/orders",
    "method": "POST",
    "expectedCount": 2,
    "requestAssertions": {
      "headers": { "x-tenant": "{{TENANT}}" },
      "json": [{ "path": "$.tenant", "equals": "{{TENANT}}" }]
    },
    "responses": [
      { "status": 503, "body": { "retry": true } },
      { "status": 200, "body": { "id": "order-1" } }
    ]
  }
]
```

Each matching request consumes one response. Exhausting the sequence fails the run unless `repeatLast: true` is explicit. `expectedCount` is checked before the run completes. Request assertions require a positive expected count so absent requests cannot pass. `requestAssertions.bodyContains` is also supported. Request mismatch diagnostics identify the mock without persisting actual credentials or payloads. A standalone **Assert mock request count** block checks the current count at a specific point in the flow. `operationName` matches the top-level GraphQL request body field; batches are not matched as an operation.

HAR import reads embedded text/base64 bodies only and groups repeated URL/method pairs into ordered responses. Remote file references are rejected. Authorization, cookie and sensitive response headers are excluded. URLs containing credentials/sensitive query parameters and response bodies containing credential fields must be sanitized before import. Imported replay defaults to the recorded exact request count. Applying it to a flow requires the current definition version and creates a new revision; it does not change queued runs.

## Permission and tenant matrices

Define identities, resources, tenant IDs and the expected HTTP status for each combination. Generation creates an ordinary API flow with one executable assertion per explicit expectation and a coverage map. Generation does not launch a run. Review the flow, choose an environment containing the required credential variables, and run it normally.

Credential headers use references such as `Bearer {{OWNER_TOKEN}}`, not literal credentials. Tenant IDs substitute `{{TENANT}}`. A denied request must have an explicit expected denial status; the generator does not infer whether a role should be allowed.

## Inbox and TOTP steps

Configure an inbox under Testing Services, then add **Wait for inbox / OTP** or **Generate test TOTP**. Inbox waits can select email/SMS/webhook, match message text, extract a six-digit OTP, first HTTP(S) link, or bounded JSON path, and store the result in a named runtime variable. Waits are limited to 30 seconds. The runner passes its actual workspace and run IDs, so an inbox bound to another run cannot be used.

Extracted values and TOTP seeds/codes join the run’s transient secret set. Results record receipt/outcome, never the extracted code. Subsequent input actions can use `{{OTP}}`; sensitive input targets are masked before DOM capture, including nested advanced targets. TOTP generation uses the configured encrypted test seed and current time.

## API and validation

All endpoints are workspace-scoped and authenticated. Creating/archiving fixtures, applying HAR mocks and generating permission flows require `flows:write`; viewers can read the fixture inventory and capabilities.

- `GET /api/runner-lab/capabilities`
- `GET /api/runner-lab/fixtures`
- `POST /api/runner-lab/fixtures` — `{name, fileName, mimeType, dataBase64}`
- `DELETE /api/runner-lab/fixtures/:id` — `{version}` archives the fixture
- `POST /api/runner-lab/har-import` — `{har, flowId?, version?}`
- `POST /api/runner-lab/permission-matrix` — `{name, identities, resources, expectations, saveFlow?}`; `saveFlow:false` previews generated steps

Regression commands (Chromium installed):

```sh
PLAYWRIGHT_BROWSERS_PATH=/tmp/testimprint-release-browsers node --import tsx test/runner-lab.mjs
PLAYWRIGHT_BROWSERS_PATH=/tmp/testimprint-release-browsers node --import tsx test/runner-lab-downloads.mjs
PLAYWRIGHT_BROWSERS_PATH=/tmp/testimprint-release-browsers node --import tsx test/runner-lab-api.mjs
```

The API regression uses a disposable database and a real claimed worker to verify frozen fixture immutability, revision guards, parent/child evidence and the canonical verdict. It never mutates a live workspace.
