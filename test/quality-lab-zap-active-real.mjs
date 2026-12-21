import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const required = process.env.QUALITY_LAB_REQUIRE_ZAP_ACTIVE === "1";
const image = "ghcr.io/zaproxy/zaproxy@sha256:9624669db72f54d86c4b46a7064518bd9bf79d8c61a4c31befa9923489f328af";
const fixtureImage = "node@sha256:43ac6c60b8f89723f746e8a92ce91abd5017e627ce1ddfe4238355d3a30b772c";
const probe = spawnSync("docker", ["info", "--format", "{{.ServerVersion}}"], { encoding: "utf8", timeout: 10_000 });
if (probe.status !== 0) {
  if (required) throw new Error("The isolated ZAP fixture requires a running Docker Engine.");
  console.log("Isolated ZAP active fixture skipped without Docker Engine.");
  process.exit(0);
}

const suffix = randomUUID().slice(0, 12);
const network = `testimprint-zap-${suffix}`;
const fixture = `testimprint-zap-fixture-${suffix}`;
const scanner = `testimprint-zap-scanner-${suffix}`;
const directory = await mkdtemp(join(tmpdir(), "testimprint-zap-active-real-"));
const report = join(directory, "active.json");
const execute = (args, timeout = 30_000) => spawnSync("docker", args, {
  encoding: "utf8", timeout, maxBuffer: 16 * 1024 * 1024,
});
let networkCreated = false;
let fixtureStarted = false;
try {
  const pulled = execute(["pull", image], 300_000);
  assert.equal(pulled.status, 0, "Pinned ZAP image could not be pulled.");
  const created = execute(["network", "create", "--internal", network]);
  assert.equal(created.status, 0, "Isolated ZAP network could not be created.");
  networkCreated = true;
  const isolated = execute(["network", "inspect", "--format", "{{.Internal}}", network]);
  assert.equal(isolated.stdout.trim(), "true", "The scanner network must have no external routing.");
  const started = execute(["run", "-d", "--name", fixture, "--network", network,
    "-v", `${resolve("test/fixtures/zap-active-target.mjs")}:/fixture.mjs:ro`,
    fixtureImage, "node", "/fixture.mjs"], 120_000);
  assert.equal(started.status, 0, "Owned ZAP target fixture could not start.");
  fixtureStarted = true;
  let ready = false;
  for (let attempt = 0; attempt < 40; attempt++) {
    const logs = execute(["logs", fixture], 5000);
    ready = logs.status === 0 && logs.stdout.includes("TARGET_READY") && logs.stdout.includes("TRAP_READY");
    if (ready) break;
    await new Promise(resolveWait => setTimeout(resolveWait, 250));
  }
  assert(ready, "Owned ZAP target fixture was not ready.");
  const inspected = execute(["inspect", "--format", "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}", fixture]);
  assert.equal(inspected.status, 0, "Owned fixture network address could not be read.");
  const fixtureIp = inspected.stdout.trim();
  assert(/^\d{1,3}(?:\.\d{1,3}){3}$/.test(fixtureIp), "Owned fixture has no IPv4 address.");
  const connection = execute(["run", "--rm", "--network", network, "--add-host", `fixture:${fixtureIp}`, image, "python3", "-c",
    "import socket,urllib.request;print(socket.gethostbyname('fixture'));print(urllib.request.urlopen('http://fixture:8080/',timeout=5).status)"], 20_000);
  assert.equal(connection.status, 0, `Pinned scanner image cannot reach its owned target: ${(connection.stderr || "").slice(-500)}`);
  await writeFile(join(directory, "scope.context"), `<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n<configuration><context><name>owned-fixture</name><desc/><inscope>true</inscope><incregexes>http://fixture:8080/.*</incregexes></context></configuration>\n`);
  await chmod(directory, 0o777);
  const scan = execute(["run", "--rm", "--name", scanner, "--network", network, "--add-host", `fixture:${fixtureIp}`, "--memory", "2g", "--cpus", "2",
    "-v", `${directory}:/zap/wrk:rw`, image,
    "zap-full-scan.py", "-t", "http://fixture:8080/", "-J", "active.json", "-n", "scope.context", "-m", "1", "-T", "2",
    "-z", "-config autoupdate.checkOnStart=false -config autoupdate.downloadNewRelease=false -config ascan.maxScanDurationInMins=2 -config ascan.threadPerHost=1"], 300_000);
  assert([0, 1, 2].includes(scan.status), `Pinned ZAP active scan failed or exceeded five minutes (exit ${scan.status}, signal ${scan.signal}).`);
  const result = JSON.parse(await readFile(report, "utf8"));
  assert(Array.isArray(result.site) && result.site.length, "ZAP did not produce a complete traditional JSON report.");
  assert.equal(result["@programName"], "ZAP");
  assert.equal(result["@version"], "2.17.0");
  const alerts = result.site.flatMap(site => site.alerts ?? []);
  const fixtureLogs = execute(["logs", fixture]);
  const requestLines = fixtureLogs.stdout.split("\n").filter(line => line.startsWith("TARGET_REQUEST "));
  console.log(`ZAP scan exit ${scan.status}; sites ${result.site.length}; target requests after probe ${requestLines.length - 1}; known paths ${["/", "/vulnerable", "/safe"].filter(path => requestLines.includes(`TARGET_REQUEST ${path}`)).join(", ")}; trap hit ${fixtureLogs.stdout.includes("OFF_ORIGIN_REQUEST")}; alerts ${alerts.map(alert => `${alert.pluginid ?? alert.alertRef}:${alert.name ?? alert.alert}`).join(", ")}`);
  console.log(`ZAP report fields ${Object.keys(result).join(", ")}; site fields ${Object.keys(result.site[0]).join(", ")}; site names ${result.site.map(site => String(site["@name"] ?? "missing")).join(", ")}; program ${String(result["@programName"])}; version ${String(result["@version"])}`);
  assert(result.site.every(site => site["@name"] === "http://fixture:8080"), "ZAP report contains a site outside the approved origin.");
  assert(requestLines.length > 2 && requestLines.includes("TARGET_REQUEST /vulnerable"), "ZAP did not actually probe the vulnerable endpoint.");
  assert(requestLines.includes("TARGET_REQUEST /safe"), "ZAP did not actually probe the escaped control endpoint.");
  const xss = alerts.filter(alert => String(alert.pluginid ?? alert.alertRef).startsWith("40012"));
  assert(xss.length, "ZAP active scan did not find the known reflected XSS fixture (rule 40012).");
  const xssUrls = xss.flatMap(alert => (alert.instances ?? []).map(instance => String(instance.uri ?? "")));
  assert(xssUrls.some(url => url.includes("/vulnerable")), "XSS evidence did not identify the vulnerable fixture.");
  assert(xssUrls.every(url => !url.includes("/safe")), "Escaped control was reported as reflected XSS.");
  assert.equal(fixtureLogs.status, 0);
  assert(!fixtureLogs.stdout.includes("OFF_ORIGIN_REQUEST"), "ZAP crossed the approved origin into the trap.");
  console.log(`Pinned ZAP active scan passed: rule 40012 found on vulnerable fixture, escaped control clear, zero off-origin trap requests, ${alerts.length} total alerts.`);
} finally {
  execute(["rm", "-f", scanner]);
  if (fixtureStarted) execute(["rm", "-f", fixture]);
  if (networkCreated) execute(["network", "rm", network]);
  await rm(directory, { recursive: true, force: true });
}
