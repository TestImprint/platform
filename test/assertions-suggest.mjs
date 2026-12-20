// test/assertions-suggest.mjs
// Run: node --import tsx test/assertions-suggest.mjs
import assert from "node:assert/strict";
import { suggestAssertions } from "../src/lib/assertions/suggest.ts";

function makeMockClient(returnValue) {
  return {
    async proposeAssertions() {
      return returnValue;
    },
  };
}

async function testHappyPath() {
  const client = makeMockClient({
    assertions: [
      { assertion_type: "url", selector: "", value: "/dashboard", afterStepIndex: 0 },
      { assertion_type: "visible", selector: "h1", value: "Welcome", afterStepIndex: 0 },
    ],
  });

  const out = await suggestAssertions(
    {
      steps: [{ action: "click", selector: "#login" }],
      snapshots: {
        0: { url: "https://x/dashboard", title: "Dash", visibleText: "Welcome", headings: ["Welcome"], landmarks: [] },
      },
    },
    { client }
  );

  assert.equal(out.assertions.length, 2, "should return both valid assertions");
  assert.equal(out.droppedMalformed, 0, "no malformed");
}

async function testMalformedDropped() {
  const client = makeMockClient({
    assertions: [
      { assertion_type: "url", selector: "", value: "/x", afterStepIndex: 0 },
      { assertion_type: "BOGUS", selector: "x", value: "y", afterStepIndex: 0 },
      { selector: "missing-type", value: "y", afterStepIndex: 0 },
    ],
  });

  const out = await suggestAssertions(
    { steps: [{}], snapshots: { 0: { url: "x", title: "", visibleText: "", headings: [], landmarks: [] } } },
    { client }
  );

  assert.equal(out.assertions.length, 1, "only the valid one survives");
  assert.equal(out.droppedMalformed, 2, "two malformed dropped");
}

async function testDedup() {
  const client = makeMockClient({
    assertions: [
      { assertion_type: "url", selector: "", value: "/dash", afterStepIndex: 0 },
      { assertion_type: "url", selector: "", value: "/dash", afterStepIndex: 1 },
      { assertion_type: "url", selector: "", value: "/dash", afterStepIndex: 2 },
    ],
  });

  const out = await suggestAssertions(
    { steps: [{}, {}, {}], snapshots: {} },
    { client }
  );

  assert.equal(out.assertions.length, 1, "dedup keeps only the earliest");
  assert.equal(out.assertions[0].afterStepIndex, 0);
}

async function testChunking() {
  let calls = 0;
  const client = {
    async proposeAssertions() {
      calls += 1;
      return { assertions: [] };
    },
  };

  const steps = Array.from({ length: 60 }, () => ({}));
  await suggestAssertions({ steps, snapshots: {} }, { client });
  assert.equal(calls, 3, "60 steps should produce 3 chunked calls");
}

async function main() {
  await testHappyPath();
  console.log("✓ happy path");
  await testMalformedDropped();
  console.log("✓ drops malformed");
  await testDedup();
  console.log("✓ dedup");
  await testChunking();
  console.log("✓ chunking");
  console.log("all tests passed");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
