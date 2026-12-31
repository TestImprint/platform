import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { parseSecuritySbom } from "../src/lib/security-sbom.ts";

const identify = (...parts) => createHmac("sha256", "workspace-test-key")
  .update(JSON.stringify(parts)).digest("hex");
const bom = (components, extra = {}) => ({ bomFormat: "CycloneDX", specVersion: "1.7", components, ...extra });
const component = (name, version, purl, extra = {}) => ({ type: "library", name, version, purl, ...extra });
const privateValue = "private-tenant-name-and-secret-value";
const input = bom([
  component("alpha", "1.2.3", "pkg:npm/alpha@1.2.3", { "bom-ref": "alpha" }),
  component("@scope/engine", "2.0.0-beta.1", "pkg:npm/%40scope/engine@2.0.0-beta.1", { "bom-ref": "engine" }),
  component("nested", "3.1.4", "pkg:npm/nested@3.1.4", { "bom-ref": "container", components: [
    component("deep", "4.0.0", "pkg:npm/deep@4.0.0", { "bom-ref": "deep" }),
  ] }),
  component("wrong-name", "1.0.0", "pkg:npm/other@1.0.0", { "bom-ref": "mismatch" }),
  component("qualified", "1.0.0", "pkg:npm/qualified@1.0.0?repository_url=private", { "bom-ref": "qualified" }),
  component(privateValue, "9.9.9", "pkg:pypi/private-tenant-name-and-secret-value@9.9.9", { "bom-ref": "python" }),
  { type: "library", name: "unknown", "bom-ref": "unknown" },
  component("engine", "2.0.0", "pkg:npm/%40scope/engine@2.0.0", { group: "@scope", "bom-ref": "engine-group" }),
], { metadata: { component: { type: "application", name: "private-app", "bom-ref": "root" } } });

const { summary, coordinates } = parseSecuritySbom(input, identify);
assert.equal(summary.format, "cyclonedx-json");
assert.equal(summary.specVersion, "1.7");
assert.equal(summary.total, 9);
assert.equal(summary.npmEligible, 5);
assert.deepEqual(summary.ecosystems, { npm: 7, pypi: 1, unidentified: 1 });
assert.deepEqual(summary.components.map(item => item.index), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
assert.deepEqual(summary.components.map(item => item.id), Array.from({ length: 9 }, (_, i) => "Component " + (i + 1)));
assert.deepEqual(coordinates.map(item => item.index), [0, 1, 2, 3, 8]);
assert.deepEqual(coordinates[1], { index: 1, purl: "pkg:npm/%40scope/engine@2.0.0-beta.1",
  name: "@scope/engine", version: "2.0.0-beta.1" });
assert(summary.components.every(item => /^[a-f0-9]{64}$/.test(item.fingerprint)));
assert(summary.components.every(item => item.advisoryAvailable === coordinates.some(row => row.index === item.index)));
const serialized = JSON.stringify(summary);
for (const privatePart of [privateValue, "pkg:", "1.2.3", "2.0.0", "root", "alpha", "engine", "qualified"]) {
  assert(!serialized.includes(privatePart), "summary must not retain package identity or version");
}
assert.deepEqual(parseSecuritySbom(JSON.stringify(input), identify).summary, summary);
assert.equal(parseSecuritySbom({ ...input, specVersion: "1.6" }, identify).summary.specVersion, "1.6");
assert.equal(parseSecuritySbom(bom([]), identify).summary.total, 0);
assert.equal(parseSecuritySbom(bom([{ type: "library", name: "unversioned", group: "", version: "" }]), identify).summary.npmEligible, 0);
assert.equal(parseSecuritySbom(bom([], { metadata: { component: {
  type: "application", name: "target", components: [component("from-target", "1.0.0", "pkg:npm/from-target@1.0.0")],
} } }), identify).summary.npmEligible, 1);

// A stable BOM reference keeps its opaque identity when components reorder.
const reversed = parseSecuritySbom(bom([...input.components].reverse()), identify).summary;
const refs = items => items.flatMap(item => [item["bom-ref"], ...refs(item.components ?? [])]);
const beforeByRef = new Map(summary.components.map((item, index) => [refs(input.components)[index], item.fingerprint]));
const reversedByRef = new Map(reversed.components.map((item, index) => [refs([...input.components].reverse())[index], item.fingerprint]));
for (const [ref, fingerprint] of beforeByRef) {
  assert.equal(reversedByRef.get(ref), fingerprint);
}
const otherWorkspace = parseSecuritySbom(input, (...parts) => createHmac("sha256", "other-workspace")
  .update(JSON.stringify(parts)).digest("hex")).summary;
assert.notEqual(otherWorkspace.components[0].fingerprint, summary.components[0].fingerprint);

const rejected = raw => assert.throws(() => parseSecuritySbom(raw, identify), error =>
  error instanceof Error && !error.message.includes(privateValue));
for (const raw of [null, false, [], {}, "{broken", bom([], { specVersion: "1.5" }),
  bom([], { bomFormat: "SPDX" }), bom([{ type: "library" }]),
  bom([component("x", "1.0.0", "not-a-purl")]),
  bom([component("x", "1.0.0", "pkg:npm/")]),
  bom([component("x", "1.0.0", "pkg:npm/x@1.0.0 bad")]),
  bom([component("x", "1.0.0", "pkg:npm/x@1.0.0", { "bom-ref": "duplicate" }),
    component("y", "1.0.0", "pkg:npm/y@1.0.0", { "bom-ref": "duplicate" })]),
  bom([component("x", "1.0.0", "pkg:npm/x@1.0.0", { "bom-ref": "root" })],
    { metadata: { component: { type: "application", name: "app", "bom-ref": "root" } } }),
  bom(Array.from({ length: 2_001 }, (_, index) => ({ type: "library", name: "package-" + index }))),
  JSON.stringify(bom([])) + " ".repeat(4 * 1024 * 1024),
]) rejected(raw);
let nested = { type: "library", name: "leaf" };
for (let depth = 0; depth < 14; depth++) nested = { type: "library", name: "parent", components: [nested] };
rejected(bom([nested]));

console.log("CycloneDX inventory passed: bounded 1.6/1.7 parsing, npm eligibility, redaction, identity and malformed input.");
