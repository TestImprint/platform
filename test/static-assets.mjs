import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Exercise the production Hono stack with a disposable Vite output directory.
const cwd = process.cwd();
const directory = await mkdtemp(join(tmpdir(), "testimprint-static-"));
const shell = '<!doctype html><script type="module" src="/assets/index-Ab_c1234.js"></script>';
try {
  Object.assign(process.env, {
    NODE_ENV: "test", REDIS_URL: "", DATABASE_URL: "file:" + join(directory, "unused.db"),
    PUBLIC_APP_URL: "invalid-public-url",
  });
  const { createApp } = await import("../src/server/app.ts");
  process.chdir(directory);
  process.env.NODE_ENV = "production";
  await mkdir("dist/assets", { recursive: true });
  await mkdir("dist/api");
  await writeFile("dist/index.html", shell);
  await writeFile("dist/assets/index-Ab_c1234.js", "export default 42;");
  await writeFile("dist/assets/flows-D8twr23-.css", "body { color: navy; }");
  await writeFile("dist/assets/unversioned.js", "export default 1;");
  await writeFile("dist/api-playground.html", "<h1>API playground</h1>");
  await writeFile("dist/api/shadow", "Static files must not shadow API routes.");
  const app = createApp();

  for (const path of ["/", "/index.html", "/index.html?check=update", "/dashboard/settings?tab=sso", "/docs/user-guide", "/docs/v1.2", "/signin"]) {
    const response = await app.request(path, { headers: { Accept: "text/html" } });
    assert.equal(response.status, 200, path);
    assert.match(response.headers.get("content-type"), /^text\/html/, path);
    assert.equal(response.headers.get("cache-control"), "no-store", path);
    assert.match(response.headers.get("content-security-policy"), /(?:^|; )script-src 'self'(?:;|$)/, path);
    assert.doesNotMatch(response.headers.get("content-security-policy"), /script-src[^;]*'unsafe-inline'/, path);
    assert.match(response.headers.get("content-security-policy"), /connect-src 'self' ws:\/\/localhost(?:;|$)/, path);
    assert.equal(await response.text(), shell, path);
  }
  for (const [path, mime] of [
    ["/assets/index-Ab_c1234.js?v=1", /javascript/],
    ["/assets/flows-D8twr23-.css", /^text\/css/],
  ]) {
    const response = await app.request(path);
    assert.equal(response.status, 200, path);
    assert.match(response.headers.get("content-type"), mime, path);
    assert.equal(response.headers.get("cache-control"), "public, max-age=31536000, immutable", path);
    assert.notEqual(await response.text(), shell, path);
  }
  const mutable = await app.request("/assets/unversioned.js");
  assert.doesNotMatch(mutable.headers.get("cache-control") ?? "", /immutable/);
  assert.equal(await mutable.text(), "export default 1;");
  const playground = await app.request("/api-playground.html");
  assert.equal(await playground.text(), "<h1>API playground</h1>");
  assert.match(playground.headers.get("content-security-policy"), /(?:^|; )script-src 'self'(?:;|$)/);

  // Recorder and picker sockets use the page location even on an alternate origin.
  const connections = async (url, publicUrl) => {
    process.env.PUBLIC_APP_URL = publicUrl;
    const response = await app.request(url, {
      headers: { "X-Forwarded-Host": "proxy.example", "X-Forwarded-Proto": "https" },
    });
    return response.headers.get("content-security-policy").split("; ").find(rule => rule.startsWith("connect-src "));
  };
  assert.equal(await connections("http://localhost:4100/signin", "https://app.example:8443/dashboard"),
    "connect-src 'self' ws://localhost:4100 wss://app.example:8443");
  assert.equal(await connections("https://app.example/signin", "https://app.example:443"),
    "connect-src 'self' wss://app.example");
  assert.equal(await connections("https://alternate.example/signin", "https://*.example"),
    "connect-src 'self' wss://alternate.example");

  assert.equal((await (await app.request("/healthz")).json()).ok, true);
  assert.equal((await app.request("/api/openapi.json")).status, 200);
  const head = await app.request("/dashboard", { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("cache-control"), "no-store");
  assert.equal(await head.text(), "");

  for (const path of [
    "/assets/index-Stale123.js?old", "/assets/old.css", "/assets/unknown",
    "/docs/images/missing.png", "/missing.js", "/missing.woff2", "/api", "/api/unknown", "/api/shadow",
  ]) {
    const response = await app.request(path, { headers: { Accept: "*/*" } });
    assert.equal(response.status, 404, path);
    assert.equal(response.headers.get("cache-control"), "no-store", path);
    assert.doesNotMatch(response.headers.get("content-type") ?? "", /html/, path);
    assert.deepEqual(await response.json(), { error: "Not found" }, path);
  }
  const script = await app.request("/old-module", { headers: { "Sec-Fetch-Dest": "script" } });
  assert.equal(script.status, 404);
  assert.equal(script.headers.get("cache-control"), "no-store");
  console.log("Production shell, hashed chunks, missing files and API fallback checks passed.");
} finally {
  process.chdir(cwd);
  await rm(directory, { recursive: true, force: true });
}
