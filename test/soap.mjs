import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { importApiCollection } from "../src/lib/api-import.ts";
import { executeApiStep, validateApiStep } from "../src/lib/runner/api-steps.ts";
import { applyEnvToStep } from "../src/lib/runner/environment-context.ts";
import { applyParametersToStep } from "../src/lib/runner/runner-plan.ts";
import { createRunnerContext } from "../src/lib/runner/step-executor.ts";

const namespaces = { v: "urn:orders", e: "http://schemas.xmlsoap.org/soap/envelope/" };
const ns12 = "http://www.w3.org/2003/05/soap-envelope";
const envelope = (body, uri = namespaces.e) =>
  '<s:Envelope xmlns:s="' + uri + '" xmlns:o="urn:orders"><s:Header><s:Fault/></s:Header><s:Body>' + body + '</s:Body></s:Envelope>';
const order = '<o:Result id="23"><o:Line>one</o:Line><o:Line>two &amp; three</o:Line><o:Note><![CDATA[saved]]></o:Note><o:Fault/></o:Result>';
let status = 200, reply = envelope(order), mime = "text/xml", received;
const service = createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  received = { body, headers: request.headers };
  response.writeHead(status, { "content-type": mime });
  response.end(reply);
});
await new Promise(resolve => service.listen(0, "127.0.0.1", resolve));
try {
  const url = "http://127.0.0.1:" + service.address().port + "/orders";
  const [soap11, soap12] = importApiCollection(await readFile(new URL("./fixtures/orders.wsdl", import.meta.url), "utf8"), url);
  const secret = "A&B<4>\"'";
  const context = createRunnerContext({ allowPrivateApi: true, vars: { orderId: secret, LINE: "two & three" }, secretValues: [secret] });
  const withChecks = (step, assertions) => ({ ...step, api: { ...step.api, assertions } });
  const run = async (step, assertions) => {
    await executeApiStep(withChecks(step, assertions), context);
    return context.apiResults[step.id];
  };
  const xml = [
    { path: "/e:Envelope/e:Body/v:Result/@id", operator: "equals", value: "23" },
    { path: "//v:Result[@id='23']/v:Line[2]/text()", operator: "equals", value: "{{LINE}}" },
    { path: "/Envelope/Body/*/Note", operator: "contains", value: "ave" },
    { path: "//Line", operator: "equals", value: "two & three" },
    { path: "//v:Result/v:Fault", operator: "exists" },
  ];
  const valid = await run(soap11, { namespaces, xml, soapFault: "reject" });
  assert.equal(valid.assertions.length, 7);
  assert.ok(valid.assertions.every(a => a.passed));
  assert.equal(received.headers.soapaction, '"urn:orders:GetOrder"');
  assert.ok(received.body.includes("A&amp;B&lt;4&gt;&quot;&apos;"));
  assert.equal(valid.request.body, "[REDACTED XML]");
  assert.equal(valid.response.body, reply);
  assert(!JSON.stringify(valid).includes("A&amp;B"));
  await assert.rejects(run(soap11, { namespaces: { ...namespaces, v: "urn:other" }, xml: [xml[0]] }), /XPath 1/);
  await assert.rejects(run(soap11, { xml: [{ path: "//Line[1]", operator: "equals", value: "{{MISSING}}" }] }), /XPath 1/);
  await assert.rejects(run(soap11, { soapFault: "expect" }), /SOAP Fault/);

  // Run snapshots apply parameters and environment values before the runtime resolves captures.
  const raw = { ...soap11, api: { ...soap11.api, body: soap11.api.body.replace("{{orderId}}", "{{first}}:{{SECOND}}:{{third}}") } };
  const filled = applyEnvToStep(applyParametersToStep(raw, { first: "a&b" }),
    { variables: { SECOND: "<Order>" }, baseUrl: null, secretValues: [] });
  context.vars.third = "x\"y";
  await run(filled, { xml, namespaces });
  assert.ok(received.body.includes("a&amp;b:&lt;Order&gt;:x&quot;y"));
  assert(!received.body.includes("&amp;amp;"));

  // Auto-detect direct SOAP Faults even without a SOAP request marker or XML MIME header.
  const get = { ...soap11, id: "feed", api: { method: "GET", url } };
  reply = envelope("<s:Fault><faultcode>s:Server</faultcode><faultstring>Declined</faultstring></s:Fault>");
  mime = "text/plain";
  for (const step of [get, soap11]) {
    await assert.rejects(run(step, { status: 200 }), /SOAP Fault/);
    const result = context.apiResults[step.id];
    assert.equal(result.status, 200);
    assert(result.assertions[0].passed && !result.assertions[1].passed);
  }
  await run(soap11, { soapFault: "expect", xml: [{ path: "//Body/Fault/faultstring", operator: "equals", value: "Declined" }] });
  status = 500;
  reply = envelope("<s:Fault><s:Code><s:Value>s:Receiver</s:Value></s:Code><s:Reason><s:Text xml:lang=\"en\">Retry later</s:Text></s:Reason></s:Fault>", ns12);
  mime = "application/soap+xml; charset=utf-8";
  await assert.rejects(run(soap12, { status: 500 }), /SOAP Fault/);
  await assert.rejects(run(soap12, { soapFault: "expect" }), /HTTP status/);
  await run(soap12, { status: [500], soapFault: "expect", xml: [{ path: "//Reason/Text/@xml:lang", operator: "equals", value: "en" }] });
  assert.equal(received.headers.soapaction, undefined);
  assert.match(received.headers["content-type"], /application\/soap\+xml.*action="urn:orders:GetOrder"/);
  status = 200;
  for (reply of [
    "<x/>", "<s:Envelope xmlns:s='" + ns12 + "'><s:Body/><s:Body/></s:Envelope>", "",
    "<root><broken>", "<!DOCTYPE r><r/>", "<r>".repeat(65) + "</r>".repeat(65),
  ]) {
    await assert.rejects(run(soap12, { soapFault: "reject" }), /SOAP envelope/);
  }
  mime = "application/xml";
  reply = "<record><name>Test</name><Password>private-text</Password></record>";
  const plain = await run(get, { xml: [{ path: "/record/name", operator: "equals", value: "Test" }] });
  assert.equal(plain.response.body, "[REDACTED XML]");
  assert(!JSON.stringify(plain).includes("private-text"));
  reply = "<record><name>A&#38;B&lt;4&gt;&quot;&apos;</name></record>";
  const encoded = await run(get, { xml: [{ path: "//name", operator: "equals", value: "{{orderId}}" }] });
  assert.equal(encoded.response.body, "[REDACTED XML]");
  reply = "<record><name>unfinished";
  await assert.rejects(run(get, { xml: [{ path: "//name", operator: "exists" }] }), /XML response/);
  assert.equal(context.apiResults.feed.response.body, "[REDACTED XML]");
  reply = "<r><Fault/><name>test</name></r>";
  await run(get, { xml: [{ path: "//Fault", operator: "exists" }] });
  const before = received;
  const exists = path => ({ path, operator: "exists" });
  for (const assertions of [
    { soapFault: "ignore" }, { xml: {} }, { xml: Array(26).fill(exists("/*")) }, { namespaces: { bad: "" } },
    { xml: [{ path: "/*", operator: "contains", value: "" }] }, { xml: [{ path: "//name", operator: "equals" }] },
    ...["//missing:Order", "//name/", "///", "/r/*[0]", "//*()","//x | //y", "//a/text()/more", "/r".repeat(33)].map(path => ({ xml: [exists(path)] })),
  ]) assert.throws(() => validateApiStep(withChecks(get, assertions)), /XPath|namespace|SOAP/);
  await assert.rejects(run(get, { xml: [exists("invalid")] }), /XPath/);
  assert.equal(received, before);
  console.log("SOAP runner passed WSDL to wire, XML interpolation, XPath, SOAP 1.1/1.2 faults, HTTP status, privacy and limits.");
} finally {
  service.closeAllConnections();
  await new Promise(resolve => service.close(resolve));
}
