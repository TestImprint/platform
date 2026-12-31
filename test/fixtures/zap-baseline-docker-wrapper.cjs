#!/usr/bin/env node
// Test-only adapter. The application launches this as zap-baseline.py and
// receives the unmodified JSON report produced by the pinned real scanner.
const { spawnSync } = require("node:child_process");
const { chmodSync, copyFileSync, writeFileSync } = require("node:fs");
const { basename, dirname, join } = require("node:path");

const image = "ghcr.io/zaproxy/zaproxy@sha256:9624669db72f54d86c4b46a7064518bd9bf79d8c61a4c31befa9923489f328af";
const value = flag => {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : undefined;
};
const target = value("-t");
const report = value("-J");
const log = value("--test-log");
const evidence = value("--test-evidence");
const container = value("--test-container");
if (!target || !report || !log || !evidence || !container || !/^testimprint-zap-baseline-[a-f0-9]{12}$/.test(container)) {
  throw new Error("Incomplete test-only ZAP baseline command.");
}
const url = new URL(target);
if (url.hostname !== "127.0.0.1" || url.pathname !== "/" || url.search || url.hash || url.username || url.password) {
  throw new Error("The test-only baseline adapter accepts only the owned loopback root.");
}
const directory = dirname(report);
const context = '<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n' +
  '<configuration><context><name>owned-baseline-fixture</name><desc/><inscope>true</inscope>' +
  '<incregexes>http://127\\.0\\.0\\.1:' + url.port + '/.*</incregexes></context></configuration>\n';
writeFileSync(join(directory, "scope.context"), context);
// The pinned ZAP container uses a different UID from the CI runner.
chmodSync(directory, 0o777);

let scan;
try {
  scan = spawnSync("docker", [
    "run", "--rm", "--name", container, "--network", "host", "--memory", "2g", "--cpus", "2",
    "-v", directory + ":/zap/wrk:rw", image,
    "zap-baseline.py", "-t", target, "-J", basename(report),
    "-n", "scope.context", "-m", "1", "-T", "2",
    "-z", "-config autoupdate.checkOnStart=false -config autoupdate.downloadNewRelease=false",
  ], { encoding: "utf8", timeout: 285_000, maxBuffer: 16 * 1024 * 1024 });
  if ([0, 1, 2].includes(scan.status)) copyFileSync(report, evidence);
  writeFileSync(log, JSON.stringify({
    status: scan.status,
    signal: scan.signal,
    error: scan.error?.message,
    stdoutTail: scan.stdout?.slice(-4000),
    stderrTail: scan.stderr?.slice(-4000),
  }));
  process.exitCode = scan.status ?? 3;
} finally {
  // A scanner container may outlive a timed-out Docker client.
  spawnSync("docker", ["rm", "-f", container], { encoding: "utf8", timeout: 10_000 });
}
