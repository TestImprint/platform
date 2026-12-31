import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer as createTcpServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer as createTlsServer } from "node:tls";
import {
  executeSecurityNetworkScan,
  getApprovedSecurityTargets,
  securityTargetConfigHash,
} from "../src/lib/security-network-scan.ts";

const previousConfig = process.env.QUALITY_LAB_NETWORK_TARGETS;
const directory = await mkdtemp(join(tmpdir(), "testimprint-network-scan-"));
const servers = [];
const sockets = new Set();
const listen = async server => {
  server.on("connection", socket => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  servers.push(server);
  return server.address().port;
};
const configure = targets => {
  process.env.QUALITY_LAB_NETWORK_TARGETS = JSON.stringify({ owned: targets, foreign: [
    { id: "other", name: "Other workspace", host: "127.0.0.1", ports: [443] },
  ] });
};

try {
  delete process.env.QUALITY_LAB_NETWORK_TARGETS;
  assert.deepEqual(getApprovedSecurityTargets("owned"), []);
  assert.equal(securityTargetConfigHash("owned", "loopback"), null);
  await assert.rejects(() => executeSecurityNetworkScan("owned", "loopback"), /not approved/);

  for (const invalid of [
    { id: "bad", name: "Scheme", host: "http://127.0.0.1", ports: [443] },
    { id: "bad", name: "Multicast", host: "224.0.0.1", ports: [443] },
    { id: "bad", name: "Unspecified", host: "::", ports: [443] },
    { id: "bad", name: "Port limit", host: "127.0.0.1", ports: Array.from({ length: 33 }, (_, index) => index + 1) },
    { id: "bad", name: "Wrong TLS port", host: "127.0.0.1", ports: [443], tlsPorts: [8443] },
    { id: "bad", name: "Unpinned DNS", host: "localhost", ports: [443] },
  ]) {
    configure([invalid]);
    assert.deepEqual(getApprovedSecurityTargets("owned"), [], invalid.name);
  }
  configure([{ id: "no-tls", name: "Explicitly no TLS", host: "127.0.0.1",
    ports: [443], tlsPorts: [] }]);
  assert.equal(getApprovedSecurityTargets("owned")[0].id, "no-tls");

  const tcp = createTcpServer();
  const openPort = await listen(tcp);
  const closed = createTcpServer();
  const closedPort = await listen(closed);
  await new Promise(resolve => closed.close(resolve));
  servers.splice(servers.indexOf(closed), 1);

  configure([{ id: "loopback", name: "Owned loopback", host: "127.0.0.1", ports: [closedPort, openPort] }]);
  const listed = getApprovedSecurityTargets("owned");
  assert.deepEqual(listed, [{ id: "loopback", name: "Owned loopback", host: "127.0.0.1",
    ports: [closedPort, openPort].sort((a, b) => a - b) }]);
  assert.deepEqual(getApprovedSecurityTargets("foreign").map(target => target.id), ["other"]);
  assert.equal(getApprovedSecurityTargets("missing").length, 0);
  const firstHash = securityTargetConfigHash("owned", "loopback");
  assert.match(firstHash, /^[a-f0-9]{64}$/);
  assert.equal(securityTargetConfigHash("owned", "other"), null);
  const result = await executeSecurityNetworkScan("owned", "loopback");
  assert.equal(result.targetId, "loopback");
  assert.equal(result.summary.addresses, 1);
  assert.equal(result.summary.portsPerAddress, 2);
  assert.equal(result.summary.open, 1);
  assert.equal(result.summary.closed, 1);
  assert.equal(result.summary.filtered, 0);
  assert.equal(result.summary.findings, 0);
  assert.deepEqual(result.findings, []);
  assert.equal(result.observations.find(row => row.port === openPort).status, "open");
  assert.equal(result.observations.find(row => row.port === closedPort).status, "closed");

  const cancelled = new AbortController();
  cancelled.abort();
  await assert.rejects(() => executeSecurityNetworkScan("owned", "loopback", cancelled.signal));

  // Every DNS answer must still match the administrator-pinned address set.
  configure([{ id: "changed", name: "Changed DNS", host: "localhost", ports: [openPort],
    addresses: ["203.0.113.7"] }]);
  await assert.rejects(() => executeSecurityNetworkScan("owned", "changed"), /DNS addresses changed/);

  const keyPath = join(directory, "key.pem");
  const certPath = join(directory, "cert.pem");
  const openssl = spawnSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes",
    "-keyout", keyPath, "-out", certPath, "-days", "1", "-subj", "/CN=localhost",
    "-addext", "subjectAltName=IP:127.0.0.1"], { timeout: 15_000, encoding: "utf8" });
  if (openssl.error?.code === "ENOENT") {
    console.log("TLS fixture skipped: OpenSSL is unavailable.");
  } else {
    assert.equal(openssl.status, 0, openssl.stderr);
    const tls = createTlsServer({ key: await readFile(keyPath), cert: await readFile(certPath) }, socket => socket.end());
    const tlsPort = await listen(tls);
    configure([{ id: "tls", name: "Self-signed TLS", host: "127.0.0.1", ports: [tlsPort], tlsPorts: [tlsPort] }]);
    assert.notEqual(securityTargetConfigHash("owned", "tls"), firstHash);
    const tlsResult = await executeSecurityNetworkScan("owned", "tls");
    assert.equal(tlsResult.summary.open, 1);
    assert.equal(tlsResult.summary.tlsChecked, 1);
    assert.equal(tlsResult.observations[0].tls.status, "invalid");
    assert.equal(tlsResult.observations[0].tls.authorized, false);
    assert(tlsResult.findings.some(finding => finding.id === "TLS_CERT_UNTRUSTED"));
    assert(!tlsResult.findings.some(finding => finding.id === "TLS_HOSTNAME_MISMATCH"));
    for (const finding of tlsResult.findings) {
      assert.match(finding.id, /^[A-Z0-9_-]{1,80}$/);
      assert.equal(finding.address, "127.0.0.1");
      assert.equal(finding.port, tlsPort);
    }
  }
  console.log("Native security network scan passed: scoped target config, fixed port bounds, local TCP status, DNS pinning, cancellation and TLS evidence.");
} finally {
  if (previousConfig === undefined) delete process.env.QUALITY_LAB_NETWORK_TARGETS;
  else process.env.QUALITY_LAB_NETWORK_TARGETS = previousConfig;
  for (const socket of sockets) socket.destroy();
  await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
  await rm(directory, { recursive: true, force: true });
}
