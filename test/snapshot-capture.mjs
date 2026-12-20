// test/snapshot-capture.mjs
// Run: node --import tsx test/snapshot-capture.mjs
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

const dom = new JSDOM(
  `
  <!DOCTYPE html>
  <html><head><title>Test Page</title></head>
  <body>
    <h1>Welcome</h1>
    <h2>Subhead</h2>
    <button>Sign in</button>
    <a href="/x">A link</a>
    <label for="email">Email</label>
    <div role="dialog">Modal text</div>
    <p>Some paragraph text here.</p>
  </body></html>
  `,
  { url: "https://example.com/dashboard" }
);

global.window = dom.window;
global.document = dom.window.document;

const { captureTrimmedSnapshot } = await import("../src/lib/snapshots/captureSnapshot.ts");

const snap = captureTrimmedSnapshot();

assert.equal(snap.url, "https://example.com/dashboard", "url captured");
assert.equal(snap.title, "Test Page", "title captured");
assert.ok(snap.visibleText.includes("Welcome"), "visibleText has heading");
assert.deepEqual(snap.headings.slice(0, 2), ["Welcome", "Subhead"], "headings captured");
assert.ok(snap.landmarks.some((l) => l.tag === "button" && l.text === "Sign in"), "button landmark");
assert.ok(snap.landmarks.some((l) => l.role === "dialog"), "dialog role landmark");
assert.ok(JSON.stringify(snap).length <= 10 * 1024, "10KB cap");

console.log("✓ snapshot capture");
console.log("all tests passed");
