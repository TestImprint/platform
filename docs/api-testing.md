# API testing

Create an API test from **Tests → New API test**. Choose the method, request URL, headers and body, then add status, JSON and schema checks. Create the flow and run it against a target URL or saved environment. An API-only flow executes without launching a browser. API steps execute in the TestImprint runner; the standalone Playwright exporter currently supports browser-only flows and rejects API steps rather than omitting their checks.

API requests are ordinary flow steps. In an existing flow, choose **Edit → Add step → api** to insert a request before, after, or between browser interactions. The run detail page shows the request, response status, assertion results, timing, and redacted evidence for each request.

## Which APIs can I test?

- **REST** — Build HTTP requests or import Postman, Insomnia, OpenAPI or Swagger requests. Check status codes, JSON fields and response schemas. Capture an ID from one response to use in the next request.
- **GraphQL over HTTP** — POST a JSON body with `query` and optional `variables`. Add a JSON assertion on the expected result, such as `$.data.order.id`. HTTP 200 alone can miss errors in the response.
- **SOAP over HTTP** — [Import a WSDL operation](#import-a-soap-operation) or enter the XML envelope and headers manually. The runner checks SOAP Faults even on HTTP 200. Use XPath to verify XML response fields.
- **GraphQL subscriptions, gRPC, WebSocket and SSE** — Use **Platform Workbench → [Database & realtime](/docs/data-streams)** for these protocols.

## Requests and variables

Supported methods are GET, POST, PUT, PATCH, DELETE, HEAD and OPTIONS. GET and HEAD do not accept bodies. JSON request bodies receive `Content-Type: application/json` automatically unless a content type was supplied.

Use `{{NAME}}` in URLs, headers, bodies and string comparison values. Values come from the run's frozen environment, resolved dataset/parameters, and earlier response captures. For example:

```json
{
  "method": "POST",
  "url": "{{API_BASE_URL}}/orders",
  "headers": { "Authorization": "Bearer {{API_TOKEN}}" },
  "body": "{\"productId\":\"{{PRODUCT_ID}}\"}",
  "assertions": {
    "status": 201,
    "json": [{ "path": "$.id", "operator": "exists" }]
  },
  "captures": [{ "name": "orderId", "path": "$.id", "secret": false }]
}
```

A subsequent API request can use `/orders/{{orderId}}`; a browser input can use `{{orderId}}` as its value. Relative request URLs resolve against the run target. Absolute request URLs retain their host; use an environment variable to choose a different API host. Missing variables fail the step instead of sending unresolved templates.

Captures read JSON by default. Set `source: "header"` to read a response header by name, or `source: "status"` for the status code. A missing captured field fails the step and clears an earlier value with the same name. Captures are secret by default; use `secret: false` only for safe identifiers or public data.

## Assertions

Without an explicit expected status, any 2xx response passes the status check. Set `status` to a number or array of allowed status codes.

JSON assertions support `exists`, `equals`, `contains`, and `type`. Paths use simple dotted syntax such as `$.items[0].id`, or JSON Pointer such as `/items/0/id`. `equals` compares JSON values; `contains` checks text; `type` accepts JSON type names such as `string`, `number`, `boolean`, `object`, `array`, or `null`.

Response schemas use structural JSON Schema Draft 7 validation. Schemas are limited to 32KB, bounded depth and complexity. Only non-recursive local references are accepted. Remote schemas, asynchronous schemas and regular-expression keywords are rejected. Format annotations are not enforced. Invalid or unsupported schemas fail the step.

## Import a SOAP operation

1. Open **Tests → New API test → Import API requests**. To use a different host, enter the complete service endpoint in **Base URL override** before choosing a file.
2. Select **Choose WSDL** and open a local `.wsdl` or `.xml` file. Choose a **SOAP operation**, check the version and destination, then select **Use operation**. This adds one editable POST request. Importing a file makes no service calls.
3. Review the generated headers and envelope. Replace placeholders such as `{{orderId}}` with test values, parameters or captures. To use a saved environment variable, rename the placeholder to match its uppercase key, such as `{{ORDER_ID}}`. The importer includes optional fields once. Remove unwanted fields and add any repeated values you need. Use environment secrets for credentials.
4. Expand **XML & SOAP assertions** and add checks. Choose **Create API test**, then run it against the intended environment. To append another operation, use **Import API requests** in the flow editor.

Use a self-contained WSDL 1.1 document with a SOAP 1.1 or 1.2 HTTP service, document/literal bindings and inline XML schemas. The importer supports element-based input messages with simple fields and nested sequence or all groups. It accepts up to 250 operations, 2 MB per file and 1 MB per request. It does not retrieve external schemas or service definitions. RPC/encoded bindings, recursive types, choices and custom SOAP header definitions require manual request setup.

For a manual request, choose POST and set the service's content type. SOAP 1.1 typically uses `text/xml` and a `SOAPAction` header. SOAP 1.2 uses `application/soap+xml` and can specify the action in that header. TestImprint XML-escapes substitutions in XML request text and attributes. Put placeholders inside ordinary text or attribute values. Write tags and CDATA directly.

### SOAP Fault handling

HTTP status and SOAP checks are independent. A detected SOAP Fault fails an ordinary test even with HTTP 200. **Require SOAP without a fault** is the WSDL import default. It requires a SOAP envelope with one Body. For negative tests, choose **Require a SOAP Fault** and set **Expected status** to the service's fault status, such as `500`. An HTTP error alone cannot satisfy the fault check.

In the run details, inspect the API step's HTTP, SOAP and XPath results separately. The runner withholds XML body evidence containing known secrets or sensitive field names. Enter credentials through secret variables so they stay out of saved request definitions.

### XPath checks

Choose **+ XPath assertion** for SOAP or ordinary XML responses. A check passes if any selected node satisfies **exists**, **equals** or **contains**. Comparisons use decoded text, including whitespace. Missing nodes fail. For example, these checks require a successful SOAP response with a ready order and an ID.

```json
{
  "assertions": {
    "status": 200,
    "soapFault": "reject",
    "namespaces": { "ord": "urn:orders" },
    "xml": [
      { "path": "//ord:Order/@id", "operator": "exists" },
      { "path": "//ord:Order/ord:Status/text()", "operator": "equals", "value": "ready" }
    ]
  }
}
```

Unprefixed names match the local name in any namespace. Use **+ Namespace mapping** to match a specific namespace URI, even if the service uses another prefix. Paths support child `/` and descendant `//` selection, `*`, one numeric position or attribute filter per element such as `Line[2]` or `Order[@id='23']`, and a final `@attribute` or `text()`. Other XPath expressions are rejected. Put variables in expected text. The runner accepts up to 25 checks, 16 namespace mappings and 32 path segments per check.

Use UTF-8 XML 1.0. Document types, processing instructions and excessively deep or complex documents are rejected. Update private connectors before using these checks. SOAP tests and XML assertions require the TestImprint runner.

## Import Postman, Insomnia or OpenAPI

1. Open [Tests](/dashboard/flows) and choose **New API test → Import API requests**. To append steps to an existing flow, open its editor and choose **Import API requests**.
2. For a different host, set **Base URL override** before picking the file. For Postman and Insomnia, a value such as `https://staging.example.com/v1` replaces the original origin or a leading base URL variable and keeps the request path. Check every destination if a collection contains multiple hosts.
3. Use **Choose JSON** or **Choose YAML** and select a local export. The preview reads the file in your browser. It never runs requests or retrieves external references.
4. Search by method, name, folder or endpoint. Select individual rows, **Select all** or **Select matches**. Selections survive filter changes. **Clear selection** resets them. **Discard file** closes the preview.
5. Choose **Add selected**. The selected requests become ordered steps in one flow. Review URLs, request bodies, variables, headers and expected responses. Move credentials to environment secrets. Use **Create API test** or save the existing flow. Run only when the targets and operations are appropriate for the selected environment.

| Export | What carries over |
| --- | --- |
| Postman v2 collection JSON | Nested folders in the picker, HTTP methods, URLs, enabled headers and query parameters, raw text, URL-encoded and GraphQL bodies |
| Insomnia v4 JSON or v5 YAML/JSON | HTTP requests in folder order, enabled headers and parameters, text, URL-encoded and GraphQL bodies. Simple variables such as `{{ _.host }}` become `{{host}}` |
| OpenAPI or Swagger JSON/YAML | Operations, path and query variables, declared success status and JSON response schema when available. Use local, non-recursive references |

Postman and Insomnia imports default to HTTP 200. The importer recognizes a single literal request-level status assertion, optionally inside a single named test. Examples include `pm.response.to.have.status(201)` and `insomnia.expect(insomnia.response.code).to.eql(201)`. It never evaluates or saves script code. Recreate other assertions, setup and captures in the editor.

Authentication settings, environments and file uploads are excluded. Common credential headers are removed and recognized sensitive fields in queries, forms and JSON use placeholders. Review all content, especially raw text, XML and custom fields, for secrets before saving. Rebuild omitted bodies and dynamic template expressions manually.

Choose one file up to 2 MB with at most 250 requests. Each request body is limited to 1 MB. YAML aliases and custom tags are unsupported. For SOAP service definitions, use [Choose WSDL](#import-a-soap-operation).

## Network boundaries and evidence

Cloud API requests accept public HTTP(S) targets. DNS resolution is checked and pinned to the validated address for the socket connection. Cross-origin redirects are blocked, including redirects that would forward authorization to another host. Same-origin redirects are limited to three. Requests have a maximum timeout of 30 seconds, bodies and responses are limited to 1MB, and stored body previews are limited to 32KB.

Use a private location to test internal services. Its connector uses the same request engine, assertions, captures and browser profiles. For isolated local development, `ALLOW_PRIVATE_API_TARGETS=1` explicitly permits private targets on the cloud runner; leave it unset for public-only execution.

Evidence redacts sensitive headers and JSON keys, signed/token query parameters, environment secrets, secret captures, and sensitive request values. Use environment secrets for credentials. Requests and API responses remain separate from browser screenshots. Required accessibility or page-performance policies need browser steps; an API-only flow cannot supply those measurements and fails a required browser policy.

The definition, resolved device profile, environment values and quality policy are frozen when dispatched. Editing a flow, rotating its variables, or changing a profile after dispatch does not change queued attempts or retries.
