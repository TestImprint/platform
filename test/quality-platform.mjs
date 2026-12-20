import assert from "node:assert/strict";
import { PNG } from "pngjs";
import { failureFingerprint, safeJson } from "../src/server/quality-intelligence.ts";
import { applyParametersToStep } from "../src/lib/runner/runner-plan.ts";
import { diffPngs } from "../src/server/visual-diff.ts";
import { requiredApiScope } from "../src/server/authorization.ts";
import { consumeSsoTransaction, createSsoTransaction } from "../src/server/sso-state.ts";

const first = failureFingerprint({
  flowId: "flow-1",
  action: "click",
  selector: "#checkout-123",
  errorMessage: "Timeout at https://example.com/orders/987 trace aabbccddeeff0011",
});
const second = failureFingerprint({
  flowId: "flow-1",
  action: "click",
  selector: "#checkout-456",
  errorMessage: "Timeout at https://example.com/orders/654 trace 1122334455667788",
});
assert.equal(first, second, "volatile URLs, numbers, and hashes should collapse into one cluster");
assert.deepEqual(safeJson("not-json", { safe: true }), { safe: true });

const parameterized = applyParametersToStep(
  {
    id: "step-1",
    action: "input",
    selector: "[name=email]",
    value: "{{ user.email }}",
    tag_name: "input",
    timestamp: 0,
    url: "https://{{ host }}/login",
    source: "test",
  },
  { "user.email": "qa@example.com", host: "app.example.com" },
);
assert.equal(parameterized.value, "qa@example.com");
assert.equal(parameterized.url, "https://app.example.com/login");

function pngWithPixel(red) {
  const png = new PNG({ width: 2, height: 2 });
  for (let index = 0; index < png.data.length; index += 4) {
    png.data[index] = 0;
    png.data[index + 1] = 0;
    png.data[index + 2] = 0;
    png.data[index + 3] = 255;
  }
  png.data[0] = red;
  return PNG.sync.write(png);
}

const visualChange = diffPngs(pngWithPixel(255), pngWithPixel(0));
assert.equal(visualChange.kind, "ok");
assert.ok(visualChange.kind === "ok" && visualChange.pixelsChanged > 0);
const ignoredChange = diffPngs(pngWithPixel(255), pngWithPixel(0), [
  { x: 0, y: 0, width: 1, height: 1 },
]);
assert.equal(ignoredChange.kind, "ok");
assert.equal(ignoredChange.kind === "ok" ? ignoredChange.pixelsChanged : -1, 0);

assert.equal(requiredApiScope("GET", "/api/quality/overview"), "read");
assert.equal(requiredApiScope("POST", "/api/flows/abc/run"), "run");
assert.equal(requiredApiScope("PATCH", "/api/quality/admin/sso/abc"), "admin");

const state = await createSsoTransaction({ connectionId: "sso-1", verifier: "pkce" });
assert.deepEqual((await consumeSsoTransaction(state))?.connectionId, "sso-1");
assert.equal(await consumeSsoTransaction(state), null, "SSO state must be one-use");

console.log("Quality platform regression checks passed.");
