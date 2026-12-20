import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { once } from "node:events";
import { createServer, loadConfigFromFile } from "vite";
import WebSocket from "ws";

// Exercise the actual Vite watcher/HMR transport against disposable files.
// Only the configured watch options are copied; app/router plugins never run.
const directory = await realpath(await mkdtemp(join(tmpdir(), "testimprint-dev-watch-")));
let server, socket;
const write = async (file, content) => { const path = join(directory, file); await mkdir(dirname(path), { recursive: true }); await writeFile(path, content); };
async function until(predicate, message, timeout = 8000) {
  const deadline = Date.now() + timeout;
  while (!predicate()) { if (Date.now() >= deadline) assert.fail(message); await new Promise((done) => setTimeout(done, 20)); }
}
try {
  await write("package.json", '{"type":"module"}');
  await write("vite.config.ts", await readFile(resolve("vite.config.ts"), "utf8"));
  await symlink(resolve("node_modules"), join(directory, "node_modules"), "dir");
  const loaded = await loadConfigFromFile({ command: "serve", mode: "test" }, join(directory, "vite.config.ts"), directory, "silent");
  assert(loaded?.config.server?.watch, "The app must configure its dev watcher.");
  const ignoredFiles = [
    "src/server/api.ts", "src/lib/codegen/emitter.ts", "src/lib/reports/junit.ts", "src/lib/data-streams/database.ts", "src/lib/quality-lab/fuzz.ts", "src/lib/browser-cloud/context.ts",
    "test/runtime.mjs", "tests/fixture.html", "packages/sdk/dist/index.d.ts", "packages/cli/build/index.js",
    "examples/service/dist/index.js", ".github/workflows/ci.yml", "var/screenshots/run.png", "backups/snapshot/db.db",
    "logs/dev.log", "development.log", "prisma/test.db", "prisma/test.db-wal", "cache.tsbuildinfo",
    "recorder/src-tauri/target/debug/app", "recorder/test-apps/net9/bin/Debug/app", ".cache/generated.txt", "docker-data/state.json",
  ];
  for (const path of ignoredFiles) await write(path, "initial");
  await write("index.html", '<div id="app"></div><script type="module" src="/src/components/Panel.ts"></script>');
  await write("src/components/Panel.ts", 'export const value = "initial"; if (import.meta.hot) import.meta.hot.accept();');
  await write("src/lib/shared.ts", 'export const value = "initial"; if (import.meta.hot) import.meta.hot.accept();');
  await write("docs/guide.md", "Initial documentation");
  await write("src/docs.ts", 'import text from "../docs/guide.md?raw"; export { text }; if (import.meta.hot) import.meta.hot.accept("../docs/guide.md?raw", () => {});');
  server = await createServer({ configFile: false, root: directory, cacheDir: join(directory, ".vite-cache"), logLevel: "silent", server: { host: "127.0.0.1", port: 0, watch: loaded.config.server.watch }, css: { postcss: { plugins: [] } }, optimizeDeps: { noDiscovery: true, include: [] } });
  const events = [], messages = [];
  server.watcher.on("all", (event, path) => events.push({ event, path: relative(directory, path).replaceAll("\\", "/") }));
  await server.listen(); const port = server.httpServer.address().port, origin = `http://127.0.0.1:${port}`;
  socket = new WebSocket(`ws://127.0.0.1:${port}/?token=${encodeURIComponent(server.config.webSocketToken)}`, "vite-hmr", { headers: { Origin: origin } });
  socket.on("message", (data) => { try { messages.push(JSON.parse(data.toString())); } catch {} });
  await once(socket, "open"); await until(() => messages.some((message) => message.type === "connected"), "Vite HMR client did not connect.");
  for (const path of ["/src/components/Panel.ts", "/src/lib/shared.ts", "/src/docs.ts", "/docs/guide.md?raw"]) { const response = await fetch(`${origin}${path}`); assert.equal(response.status, 200, await response.text()); }
  await until(() => Object.values(server.watcher.getWatched()).some((files) => files.includes("Panel.ts")), "Frontend fixture was not watched.");
  const watched = () => Object.entries(server.watcher.getWatched()).flatMap(([path, files]) => files.map((file) => relative(directory, join(path, file)).replaceAll("\\", "/")));
  assert.deepEqual(watched().filter((path) => ignoredFiles.includes(path)), [], "Backend/generated artifacts must not be watched.");
  const start = messages.length;
  for (const path of ignoredFiles) await write(path, "updated");
  await write("src/server/new-file.ts", "export const added = true;");
  await write("tests/new-fixture.html", "<p>Unrelated backend test fixture</p>");
  await write("src/components/Panel.ts", 'export const value = "updated"; if (import.meta.hot) import.meta.hot.accept();');
  await until(() => messages.slice(start).some((message) => message.type === "update" && message.updates.some((update) => update.path === "/src/components/Panel.ts")), "Frontend edits must still emit HMR.");
  // Give filesystem batches a bounded quiet period to expose unwanted reloads.
  await new Promise((done) => setTimeout(done, 300));
  assert(!events.some(({ path }) => ignoredFiles.includes(path) || path === "src/server/new-file.ts" || path === "tests/new-fixture.html"), "Ignored edits must not reach Vite's file-change pipeline.");
  assert(!messages.slice(start).some((message) => message.type === "full-reload" || message.type === "error"), "Backend/artifact edits must not reload the browser.");
  const sharedStart = messages.length;
  await write("src/lib/shared.ts", 'export const value = "shared update"; if (import.meta.hot) import.meta.hot.accept();');
  await until(() => messages.slice(sharedStart).some((message) => message.type === "update" && message.updates.some((update) => update.path === "/src/lib/shared.ts")), "Shared frontend source must still emit HMR.");
  const docsStart = messages.length; await write("docs/guide.md", "Updated documentation");
  await until(() => messages.slice(docsStart).some((message) => message.type === "update" && message.updates.some((update) => update.acceptedPath?.startsWith("/docs/guide.md"))), "Documentation edits must still update their frontend importer.");
  assert((await (await fetch(`${origin}/docs/guide.md?raw`)).text()).includes("Updated documentation"));
  const htmlStart = messages.length; await write("index.html", '<p>Updated frontend HTML</p><script type="module" src="/src/components/Panel.ts"></script>');
  await until(() => messages.slice(htmlStart).some((message) => message.type === "full-reload"), "Frontend HTML must retain normal reload behavior.");
  assert.equal(await readFile(join(directory, "src/server/api.ts"), "utf8"), "updated");
  console.log("Dev watcher regression passed: backend/tests/generated artifacts stay quiet; frontend/shared/docs HMR and HTML reloads still work.");
} finally { socket?.terminate(); await server?.close(); await rm(directory, { recursive: true, force: true }); }
