import assert from "node:assert/strict";
import { QueryClient } from "@tanstack/react-query";
import { authQueryOptions } from "../src/lib/auth.ts";

const originalFetch = globalThis.fetch;
const user = { id: "auth-test-user", email: "auth@test.invalid", workspace: "Auth", name: "Tester", image: null, activeWorkspace: null };
const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
let requests = 0;
const useResponses = (...responses) => {
  requests = 0;
  globalThis.fetch = async (url, options) => {
    assert.equal(url, "/api/auth/me");
    assert(options.signal instanceof AbortSignal);
    const response = responses[Math.min(requests++, responses.length - 1)];
    if (response instanceof Error) throw response;
    return new Response(response.status === 200 ? JSON.stringify(user) : "null", { status: response.status, headers: { "Content-Type": "application/json" } });
  };
};
const fetchAuth = () => client.fetchQuery({ ...authQueryOptions, staleTime: 0, retryDelay: 0 });
try {
  useResponses({ status: 500 }, { status: 502 }, { status: 503 }, { status: 200 });
  assert.deepEqual(await fetchAuth(), user);
  assert.equal(requests, 4);
  assert.deepEqual(client.getQueryData(authQueryOptions.queryKey), user);

  useResponses(new TypeError("Failed to fetch"), { status: 200 });
  assert.deepEqual(await fetchAuth(), user);
  assert.equal(requests, 2);

  useResponses({ status: 500 });
  await assert.rejects(fetchAuth(), /Unable to verify your session/);
  assert.equal(requests, 7, "Server outage retries must be bounded.");
  assert.deepEqual(client.getQueryData(authQueryOptions.queryKey), user, "A failed session refresh must retain the signed-in cache.");

  useResponses({ status: 403 });
  await assert.rejects(fetchAuth(), /Unable to verify your session/);
  assert.equal(requests, 1);
  assert.deepEqual(client.getQueryData(authQueryOptions.queryKey), user);

  useResponses({ status: 401 });
  assert.equal(await fetchAuth(), null);
  assert.equal(requests, 1, "A genuine signed-out response must not retry.");
  assert.equal(client.getQueryData(authQueryOptions.queryKey), null);
  console.log("Auth recovery passed: transient HTTP/network recovery, bounded failures, preserved session cache and immediate genuine sign-out.");
} finally {
  globalThis.fetch = originalFetch;
  client.clear();
}
