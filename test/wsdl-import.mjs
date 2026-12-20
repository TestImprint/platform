import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { importApiCollection } from "../src/lib/api-import.ts";
import { importWsdl } from "../src/lib/wsdl-import.ts";
import { validateApiStep } from "../src/lib/runner/api-steps.ts";

const wsdl = await readFile(new URL("./fixtures/orders.wsdl", import.meta.url), "utf8");
const steps = importApiCollection("\uFEFF" + wsdl);
assert.deepEqual(steps.map(step => step.text_content), ["GetOrder · Orders11 (SOAP 1.1)", "GetOrder · Orders12 (SOAP 1.2)"]);
assert.notEqual(steps[0].id, steps[1].id);
for (const step of steps) {
  validateApiStep(step);
  assert.equal(step.action, "api");
  assert.equal(step.api.method, "POST");
  assert.equal(step.api.url, step.url);
  assert.equal(step.api.assertions.soapFault, "reject");
  assert.match(step.api.body, /xmlns:m1="urn:orders"/);
  assert.ok(step.api.body.includes("<m1:GetOrder><m1:orderId>{{orderId}}</m1:orderId></m1:GetOrder>"));
}
const [first, second] = steps.map(step => step.api);
assert.equal(first.url, "https://api.example.test/soap/11");
assert.deepEqual(first.headers, { "Content-Type": "text/xml; charset=utf-8", SOAPAction: '"urn:orders:GetOrder"' });
assert.ok(first.body.includes('xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"'));
assert.equal(second.url, "https://api.example.test/soap/12");
assert.deepEqual(second.headers, { "Content-Type": 'application/soap+xml; charset=utf-8; action="urn:orders:GetOrder"' });
assert.ok(second.body.includes('xmlns:soap="http://www.w3.org/2003/05/soap-envelope"'));
for (const endpoint of ["https://staging.example.test/orders", "{{SOAP_URL}}", "/test/orders"]) {
  for (const step of importApiCollection(wsdl, endpoint)) assert.equal(step.api.url, endpoint);
}
const noAction = importWsdl(wsdl.replaceAll('soapAction="urn:orders:GetOrder"', ""));
assert.equal(noAction[0].api.headers.SOAPAction, '""');
assert.equal(noAction[1].api.headers["Content-Type"], "application/soap+xml; charset=utf-8");

// Named types and schema refs are resolved by namespace. Local fields can be unqualified.
const nested = wsdl.replace('elementFormDefault="qualified"', 'elementFormDefault="unqualified"')
  .replace('<xs:element name="GetOrder">', `<xs:element name="GetOrder" type="o:Request"/>
      <xs:element name="region" type="xs:string"/>
      <xs:complexType name="Request"><xs:sequence>
        <xs:element ref="o:region"/>
        <xs:element name="search">
      `)
  .replace("</xs:schema>", "</xs:sequence></xs:complexType></xs:schema>");
const nestedXml = importWsdl(nested)[0].api.body;
assert.ok(nestedXml.includes("<m1:region>{{region}}</m1:region><search><orderId>{{orderId}}</orderId></search>"));
const fields = '<xs:element name="orderId" type="xs:string"/>';
const repeats = importWsdl(wsdl.replace(fields, fields.repeat(3)))[0].api.body;
assert.deepEqual(repeats.match(/\{\{[^}]+\}\}/g), ["{{orderId}}", "{{orderId_2}}", "{{orderId_3}}"]);
assert.throws(() => importWsdl(nested.replace('name="search"', 'name="search" type="o:Request"')), /Recursive/);
assert.throws(() => importWsdl(wsdl.replace("o:GetOrder", "other:GetOrder")), /namespace prefix/);
assert.throws(() => importWsdl(wsdl.replace('name="GetOrder"', 'name="Bad Name"')), /unsupported WSDL name/);
assert.throws(() => importWsdl(wsdl.replace("document", "rpc")), /document\/literal/);
assert.throws(() => importWsdl(wsdl.replace("literal", "encoded")), /document\/literal/);
assert.throws(() => importWsdl(wsdl.replace("urn:orders:GetOrder", "urn:orders:&#10;GetOrder")), /SOAP action/);
assert.throws(() => importWsdl(wsdl.replace("<types>", '<import location="missing.wsdl"/><types>')), /External/);
assert.throws(() => importWsdl(wsdl.replace(fields, '<xs:include schemaLocation="more.xsd"/>')), /External/);
assert.throws(() => importWsdl(wsdl.replace("<definitions", "<!DOCTYPE definitions><definitions")), /document types/);
assert.throws(() => importWsdl(wsdl.replace("<types>", "<?example x?><types>")), /processing instructions/);
assert.throws(() => importWsdl(wsdl.replace("<types>", "<types>" + "<a>".repeat(48))), /complexity/);
assert.throws(() => importWsdl(wsdl.replaceAll("https://api.example.test", "file:///tmp")), /HTTP/);
assert.throws(() => importWsdl(wsdl, "https://user:password@example.test/"), /credentials/);
assert.throws(() => importWsdl(wsdl.replace("</definitions>", "")), /Malformed/);
assert.throws(() => importWsdl("<definitions/>"), /WSDL 1\.1/);
assert.throws(() => importWsdl("x".repeat(2 * 1024 * 1024 + 1)), /2MB/);
assert.throws(() => importWsdl(wsdl.replace("</service>", '<port name="extra" binding="o:Soap11"/>'.repeat(249) + "</service>")), /250/);
console.log("WSDL import passed for SOAP 1.1 and 1.2, namespaces, request templates, endpoint overrides and invalid files.");
