import assert from "node:assert/strict";

// These intentionally different defaults must have no bearing on a workspace's
// client. Intercept SDK traffic to verify each request without a vendor account.
Object.assign(process.env, {
  NODE_ENV: "test", DATABASE_URL: "file::memory:",
  ANTHROPIC_API_KEY: "env-anthropic", ANTHROPIC_AUTH_TOKEN: "env-token",
  ANTHROPIC_BASE_URL: "https://ignored.example.invalid",
  OPENAI_API_KEY: "env-openai", OPENAI_ORG_ID: "env-org", OPENAI_PROJECT_ID: "env-project",
  OPENAI_BASE_URL: "https://ignored.example.invalid",
});
const { testAI } = await import("../src/server/ai/provider.ts");

const configs = ["anthropic", "openai", "openrouter", "deepseek"].map(provider => ({
  provider, model: "model-" + provider, apiKey: "key-" + provider, baseURL: "https://" + provider + ".example.invalid",
}));
const original = globalThis.fetch;
const calls = [];
const secret = "private-message-do-not-forward";
let status = 200;
let answer = '{"status":"ok"}';
let incomplete = false;
globalThis.fetch = async (url, init) => {
  const body = JSON.parse(init.body);
  calls.push({ url: String(url), headers: new Headers(init.headers), redirect: init.redirect, body });
  if (status !== 200) return Response.json({ error: { message: secret } }, { status });
  if (body.model === "model-anthropic") {
    return Response.json({
      content: [{ type: "text", text: answer }],
      stop_reason: incomplete ? "max_tokens" : "end_turn",
    });
  }
  return Response.json({
    choices: [{ message: { role: "assistant", content: answer }, finish_reason: incomplete ? "length" : "stop" }],
  });
};

try {
  await Promise.all(configs.map(cfg => testAI(cfg)));
  assert.equal(calls.length, configs.length);
  for (const { provider, model, apiKey, baseURL } of configs) {
    const { url, headers, body, redirect } = calls.find(call => call.body.model === model);
    const anthropic = provider === "anthropic";
    assert.equal(url, baseURL + (anthropic ? "/v1/messages" : "/chat/completions"));
    assert.equal(redirect, "error");
    assert.equal(headers.get("authorization"), anthropic ? null : "Bearer " + apiKey);
    assert.equal(headers.get("x-api-key"), anthropic ? apiKey : null);
    assert.equal(headers.get("openai-organization"), null);
    assert.equal(headers.get("openai-project"), null);
    assert.ok(!JSON.stringify(body).includes(apiKey));
    assert.equal(body.messages.at(-1).content, 'Return {"status":"ok"}.');
    if (provider === "deepseek") {
      assert.deepEqual(body.response_format, { type: "json_object" });
      assert.match(body.messages[0].content, /JSON object matching this schema/);
    } else {
      const format = anthropic ? body.output_config.format : body.response_format;
      assert.equal(format.type, "json_schema");
      if (!anthropic) assert.equal(format.json_schema.strict, true);
      const schema = anthropic ? format.schema : format.json_schema.schema;
      assert.equal(schema.additionalProperties, false);
      assert.deepEqual(schema.required, ["status"]);
    }
    if (provider === "openrouter") assert.equal(body.provider.require_parameters, true);
    assert.ok((provider === "openai" ? body.max_completion_tokens : body.max_tokens) > 0);
  }
  const safeFailure = error => error instanceof Error && !error.message.includes(secret)
    && !error.message.includes("key-") && !error.cause;
  for (const cfg of configs) {
    for (answer of [secret, JSON.stringify({ status: secret }), JSON.stringify({ status: "ok", unexpected: secret })]) {
      await assert.rejects(testAI(cfg), safeFailure);
    }
    answer = '{"status":"ok"}';
    incomplete = true;
    await assert.rejects(testAI(cfg), safeFailure);
    incomplete = false;
    for (status of [401, 429, 500]) {
      const previous = calls.length;
      await assert.rejects(testAI(cfg), safeFailure);
      assert.equal(calls.length, previous + 1, "Do not retry or fall back to another provider");
    }
    status = 200;
  }
  console.log("AI provider checks passed for Anthropic, OpenAI, OpenRouter and DeepSeek, including isolation, validation and error privacy.");
} finally {
  globalThis.fetch = original;
}
