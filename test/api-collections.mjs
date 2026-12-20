import assert from "node:assert/strict";
import { createServer } from "node:http";
import {
  previewApiCollection,
  importApiCollection,
} from "../src/lib/api-import.ts";
import {
  executeApiStep,
  validateApiStep,
} from "../src/lib/runner/api-steps.ts";
import { createRunnerContext } from "../src/lib/runner/step-executor.ts";

const preview = (doc, base) => previewApiCollection(JSON.stringify(doc), base);
const postman = (script) => ({
  item: [
    {
      name: "Orders",
      item: [
        {
          name: "Create",
          event: [{ listen: "test", script: { exec: script } }],
          request: {
            method: "POST",
            url: {
              raw: "https://user:never-copy@example.test/orders?disabled=never-copy",
              query: [
                { key: "disabled", value: "never-copy", disabled: true },
                { key: "filter", value: "two words" },
                { key: "auth_token", value: "never-copy" },
                { key: "v", value: "{{version}}" },
              ],
            },
            header: [
              { key: "Content-length", value: "4" },
              { key: "X-Api-Key", value: "never-copy" },
              { key: "X-Trace", value: "{{ trace }}" },
              { key: "X-Off", value: "never-copy", disabled: true },
            ],
            body: {
              mode: "raw",
              options: { raw: { language: "json" } },
              raw: '{"user":{"password":"never-copy"},"sku":"one"}',
            },
            auth: {
              type: "bearer",
              bearer: [{ key: "token", value: "never-copy" }],
            },
          },
        },
      ],
    },
  ],
  variable: [{ key: "version", value: "never-copy" }],
});
const result = preview(
  postman([
    'pm.test("created", function () {',
    "pm.response.to.have.status(201);",
    "});",
  ]),
);
const [first] = result.entries;
assert.equal(first.folder, "Orders");
assert.equal(result.format, "Postman");
assert.equal(
  first.step.api.url,
  "https://example.test/orders?filter=two%20words&auth_token={{AUTH_TOKEN}}&v={{version}}",
);
assert.equal(first.step.api.assertions.status, 201);
assert.deepEqual(first.step.api.headers, {
  "Content-Type": "application/json",
  "X-Trace": "{{trace}}",
});
assert.equal(JSON.parse(first.step.api.body).user.password, "{{PASSWORD}}");
assert(!JSON.stringify(result).includes("never-copy"));
assert(!JSON.stringify(result).includes("pm.response"));
validateApiStep(first.step);
for (const script of [
  "// pm.response.to.have.status(201);",
  "if(false) pm.response.to.have.status(201);",
  "pm.response.to.have.status(201); throw Error('never-copy')",
  "pm.test('x',()=>{pm.response.to.have.status(900);});",
]) {
  const out = preview(postman(script)).entries[0];
  assert.equal(out.step.api.assertions.status, 200);
  assert(out.warnings.some((w) => w.includes("skipped")));
  assert(!JSON.stringify(out).includes("never-copy"));
}
const [structured] = importApiCollection(
  JSON.stringify({
    item: [
      {
        name: "Read",
        request: {
          url: {
            protocol: "https",
            host: ["api", "example", "test"],
            path: ["books", ":id"],
            query: [{ key: "include", value: "all" }],
          },
        },
      },
    ],
  }),
);
assert.equal(
  structured.api.url,
  "https://api.example.test/books/{{id}}?include=all",
);
const body = preview(
  {
    item: [
      {
        request: {
          method: "POST",
          url: "/login",
          body: {
            mode: "urlencoded",
            urlencoded: [
              { key: "password", value: "never-copy" },
              { key: "name", value: "{{user}}" },
            ],
          },
        },
      },
    ],
  },
  "https://staging.test/v1/",
);
assert.equal(body.entries[0].step.api.url, "https://staging.test/v1/login");
assert.equal(
  body.entries[0].step.api.body,
  "password={{PASSWORD}}&name={{user}}",
);

const legacy = {
  _type: "export",
  __export_format: 4,
  resources: [
    {
      _type: "request",
      _id: "r1",
      parentId: "g1",
      name: "Lookup",
      method: "GET",
      url: "{{ _.host }}/users/:id",
      metaSortKey: 2,
      parameters: [
        { name: "v", value: "{{ _.version }}" },
        { name: "key", value: "never-copy", disabled: true },
      ],
      headers: [
        { name: "Authorization", value: "never-copy" },
        { name: "X-Custom", value: "{{ _.value }}" },
      ],
    },
    { _type: "workspace", _id: "w", name: "My API" },
    { _type: "request_group", _id: "g1", parentId: "w", name: "Users" },
    { _type: "environment", name: "Secrets", data: { password: "never-copy" } },
    {
      _type: "request",
      _id: "r2",
      parentId: "g1",
      name: "Init",
      method: "GET",
      url: "https://old.test/status",
      metaSortKey: 1,
    },
    { _type: "grpc_request", name: "Unsupported" },
  ],
};
const old = preview(legacy);
assert.equal(old.format, "Insomnia");
assert.deepEqual(
  old.entries.map((e) => [e.folder, e.step.text_content]),
  [
    ["Users", "Init"],
    ["Users", "Lookup"],
  ],
);
assert.equal(
  old.entries[1].step.api.url,
  "{{host}}/users/{{id}}?v={{version}}",
);
assert.equal(old.entries[1].step.api.headers["X-Custom"], "{{value}}");
assert(old.warnings.length);
assert(!JSON.stringify(old).includes("never-copy"));
assert.deepEqual(
  preview(legacy, "https://staging.test").entries.map((e) => e.step.api.url),
  [
    "https://staging.test/status",
    "https://staging.test/users/{{id}}?v={{version}}",
  ],
);
const v5 = [
  "type: collection.insomnia.rest/5.0",
  "name: Checkout",
  "collection:",
  "  - name: Users",
  "    children:",
  "      - name: Write",
  "        children:",
  "          - name: Create user",
  "            url: '{{ _.base }}/users'",
  "            method: POST",
  "            parameters:",
  "              - name: filter",
  "                value: new users",
  "            authentication: { type: bearer, token: never-copy }",
  "            body:",
  "              mimeType: application/json",
  '              text: \'{"name":"{{ _.name }}"}\'',
  "            scripts:",
  "              preRequest: throw Error('never-copy')",
  "              afterResponse: |",
  "                insomnia.test('created', () => {",
  "                  insomnia.expect(insomnia.response.code).to.eql(201);",
  "                });",
  "environments: { secret: never-copy }",
].join("\n");
const modern = previewApiCollection("\uFEFF" + v5);
assert.equal(modern.entries[0].folder, "Users / Write");
const step = modern.entries[0].step;
assert.equal(step.api.url, "{{base}}/users?filter=new%20users");
assert.equal(step.api.body, '{"name":"{{name}}"}');
assert.equal(step.api.assertions.status, 201);
assert(!JSON.stringify(modern).includes("never-copy"));
validateApiStep(step);
const json = preview({
  type: "collection.insomnia.rest/5.0",
  collection: [
    {
      url: "https://app.test/graphql",
      method: "POST",
      body: {
        mimeType: "application/graphql",
        text: '{"query":"query { ping }","variables":{}}',
      },
    },
  ],
});
assert.equal(JSON.parse(json.entries[0].step.api.body).query, "query { ping }");
assert.equal(
  previewApiCollection(
    "openapi: 3.0.0\npaths:\n  /status:\n    get:\n      responses:\n        '204': {description: ok}",
  ).entries[0].step.api.assertions.status,
  204,
);
assert.throws(
  () =>
    previewApiCollection(
      "type: collection.insomnia.rest/5.0\ncollection: &x []\nmore: *x",
    ),
  /Invalid/,
);
assert.throws(
  () =>
    previewApiCollection(
      "type: collection.insomnia.rest/5.0\ncollection: [never-copy",
    ),
  (e) => !e.message.includes("never-copy"),
);
assert.throws(
  () => preview(legacy, "https://name:never-copy@app.test"),
  (e) => !e.message.includes("never-copy"),
);
assert.throws(
  () =>
    preview({
      item: Array.from({ length: 251 }, () => ({
        request: "https://sample.test",
      })),
    }),
  /250/,
);
assert.throws(() => previewApiCollection("é".repeat(1100000)), /2MB/);
assert.throws(
  () =>
    preview({
      ...legacy,
      resources: [{ _type: "request_group", _id: "a", parentId: "a" }],
    }),
  /circular/,
);
assert.throws(
  () => preview({ item: [{ request: "file:///not-supported" }] }),
  /no supported/,
);
const calls = [];
const server = createServer(async (req, res) => {
  let data = "";
  for await (const chunk of req) data += chunk;
  calls.push([req.method, req.url, JSON.parse(data)]);
  res.writeHead(201, { "Content-Type": "application/json" });
  res.end("{}");
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
try {
  const targetUrl = "http://127.0.0.1:" + server.address().port;
  const test = previewApiCollection(v5, targetUrl).entries[0].step;
  const second = preview(
    postman("pm.expect(pm.response.code).to.eql(201);"),
    targetUrl,
  ).entries[0].step;
  assert.equal(calls.length, 0);
  const context = createRunnerContext({
    targetUrl,
    allowPrivateApi: true,
    vars: {
      name: "Alice",
      AUTH_TOKEN: "fixture",
      version: "2",
      trace: "local",
      PASSWORD: "dummy",
    },
  });
  await executeApiStep(test, context);
  await executeApiStep(second, context);
  assert.deepEqual(calls, [
    ["POST", "/users?filter=new%20users", { name: "Alice" }],
    [
      "POST",
      "/orders?filter=two%20words&auth_token=fixture&v=2",
      { user: { password: "dummy" }, sku: "one" },
    ],
  ]);
} finally {
  server.close();
}
console.log(
  "API collections passed for Insomnia v4/v5, JSON, YAML, Postman, folder ordering, credentials, scripts, bounds, placeholders and loopback execution.",
);
