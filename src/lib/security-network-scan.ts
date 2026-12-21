import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { BlockList, createConnection, isIP, type Socket } from "node:net";
import { checkServerIdentity, connect as connectTls, type TLSSocket } from "node:tls";

const MAX_TARGETS = 100;
const MAX_PORTS = 32;
const MAX_ADDRESSES = 4;
const CONNECT_TIMEOUT_MS = 3_000;
const SCAN_TIMEOUT_MS = 120_000;
const MAX_CONCURRENCY = 4;
const DEFAULT_TLS_PORTS = new Set([443, 465, 636, 853, 989, 990, 992, 993, 995, 8443, 9443]);

const blockedAddresses = new BlockList();
blockedAddresses.addSubnet("0.0.0.0", 8);
blockedAddresses.addSubnet("224.0.0.0", 4);
blockedAddresses.addSubnet("240.0.0.0", 4);
blockedAddresses.addAddress("::", "ipv6");
blockedAddresses.addSubnet("ff00::", 8, "ipv6");
// Transition addresses can conceal a disallowed IPv4 destination.
blockedAddresses.addSubnet("64:ff9b::", 96, "ipv6");
blockedAddresses.addSubnet("2002::", 16, "ipv6");
blockedAddresses.addSubnet("2001::", 32, "ipv6");

export type ApprovedSecurityTarget = { id: string; name: string; host: string; ports: number[] };
type TargetConfig = ApprovedSecurityTarget & { tlsPorts: number[]; addresses: string[] };
export type SecurityNetworkFinding = {
  id: string;
  severity: "high" | "moderate" | "low" | "info";
  address: string;
  port: number;
  evidence: string;
};
export type SecurityNetworkTlsEvidence = {
  status: "valid" | "invalid" | "unavailable";
  authorized: boolean;
  protocol?: string;
  validFrom?: string;
  validTo?: string;
  reason?: string;
};
export type SecurityNetworkObservation = {
  address: string;
  port: number;
  status: "open" | "closed" | "filtered";
  tls?: SecurityNetworkTlsEvidence;
};
export type SecurityNetworkScanResult = {
  targetId: string;
  targetName: string;
  host: string;
  observations: SecurityNetworkObservation[];
  findings: SecurityNetworkFinding[];
  summary: {
    addresses: number;
    portsPerAddress: number;
    open: number;
    closed: number;
    filtered: number;
    tlsChecked: number;
    findings: number;
  };
};

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

function canonicalIp(value: string): string | null {
  const family = isIP(value);
  if (!family) return null;
  try {
    return family === 6 ? new URL(`http://[${value}]/`).hostname.slice(1, -1) : value;
  } catch {
    return null;
  }
}

function permittedIp(value: string): string | null {
  const address = canonicalIp(value);
  if (!address) return null;
  const family = isIP(address);
  return blockedAddresses.check(address, family === 6 ? "ipv6" : "ipv4") ? null : address;
}

function validHostname(value: string): boolean {
  return value.length <= 253 && value.split(".").every(label =>
    label.length > 0 && label.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label));
}

function portList(value: unknown, maximum: number, minimum = 1): number[] | null {
  if (!Array.isArray(value) || value.length < minimum || value.length > maximum ||
    value.some(port => !Number.isInteger(port) || port < 1 || port > 65535)) return null;
  const ports = [...new Set(value as number[])];
  return ports.length === value.length ? ports.sort((a, b) => a - b) : null;
}

function parseTarget(value: unknown): TargetConfig | null {
  const row = object(value);
  if (!row || typeof row.id !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(row.id) ||
    typeof row.name !== "string" || !row.name.trim() || row.name.length > 100 ||
    typeof row.host !== "string" || !row.host.trim() || row.host.length > 253) return null;
  const ports = portList(row.ports, MAX_PORTS);
  if (!ports) return null;
  const rawHost = row.host.trim().toLowerCase().replace(/\.$/, "");
  const literal = canonicalIp(rawHost);
  if (!literal && !validHostname(rawHost)) return null;
  if (literal && !permittedIp(literal)) return null;
  const host = literal || rawHost;
  let addresses: string[] = [];
  if (!literal) {
    if (!Array.isArray(row.addresses) || row.addresses.length < 1 || row.addresses.length > MAX_ADDRESSES ||
      row.addresses.some(address => typeof address !== "string" || !permittedIp(address))) return null;
    addresses = (row.addresses as string[]).map(address => permittedIp(address)!);
    if (new Set(addresses).size !== addresses.length) return null;
    addresses.sort();
  } else if (row.addresses !== undefined) {
    // Literal targets are approved by the host itself; no alternate destination is accepted.
    return null;
  }
  const tlsPorts = row.tlsPorts === undefined
    ? ports.filter(port => DEFAULT_TLS_PORTS.has(port))
    : portList(row.tlsPorts, MAX_PORTS, 0);
  if (!tlsPorts || tlsPorts.some(port => !ports.includes(port))) return null;
  return { id: row.id, name: row.name.trim(), host, ports, tlsPorts, addresses };
}

function targetConfigs(workspaceId: string): TargetConfig[] {
  const raw = process.env.QUALITY_LAB_NETWORK_TARGETS;
  if (!raw || Buffer.byteLength(raw) > 128 * 1024) return [];
  try {
    const root = object(JSON.parse(raw));
    if (!root || !Object.hasOwn(root, workspaceId)) return [];
    const rows = root[workspaceId];
    if (!Array.isArray(rows) || rows.length > MAX_TARGETS) return [];
    const targets = rows.map(parseTarget);
    if (targets.some(target => !target)) return [];
    const valid = targets as TargetConfig[];
    return new Set(valid.map(target => target.id)).size === valid.length ? valid : [];
  } catch {
    return [];
  }
}

function configHash(target: TargetConfig) {
  return createHash("sha256").update(JSON.stringify(target)).digest("hex");
}

/** Build the displayed destination and its optional approval revision from the same snapshot. */
export function getApprovedSecurityTargets(workspaceId: string, revision?: (hash: string) => string) {
  return targetConfigs(workspaceId).map(target => {
    const { id, name, host, ports } = target;
    return { id, name, host, ports, ...(revision && { configHash: revision(configHash(target)) }) };
  });
}

/** Freeze the entire destination and TLS policy when a job is queued. */
export function securityTargetConfigHash(workspaceId: string, targetId: string): string | null {
  const target = targetConfigs(workspaceId).find(value => value.id === targetId);
  return target ? configHash(target) : null;
}

function cancelled(signal: AbortSignal): Error {
  return new Error(signal.reason instanceof Error && signal.reason.message === "Security scan exceeded 120 seconds."
    ? "Security scan exceeded 120 seconds." : "Security scan was cancelled.");
}

async function resolveApprovedAddresses(target: TargetConfig, signal: AbortSignal): Promise<string[]> {
  if (isIP(target.host)) return [target.host];
  signal.throwIfAborted();
  const records = await new Promise<Array<{ address: string; family: number }>>((resolve, reject) => {
    let finished = false;
    const done = (error?: Error, value?: Array<{ address: string; family: number }>) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", aborted);
      if (error) reject(error); else resolve(value!);
    };
    const aborted = () => done(cancelled(signal));
    const timer = setTimeout(() => done(new Error("Approved security target DNS timed out.")), CONNECT_TIMEOUT_MS);
    signal.addEventListener("abort", aborted, { once: true });
    lookup(target.host, { all: true, verbatim: true }).then(value => done(undefined, value), () => done(new Error("Approved security target could not be resolved.")));
    if (signal.aborted) aborted();
  });
  if (!Array.isArray(records) || !records.length || records.length > MAX_ADDRESSES) {
    throw new Error("Approved security target DNS returned an unsupported address set.");
  }
  const addresses = records.map(record => permittedIp(record.address));
  if (addresses.some(address => !address) || new Set(addresses).size !== addresses.length ||
    addresses.slice().sort().join("|") !== target.addresses.join("|")) {
    throw new Error("Approved security target DNS addresses changed; update administrator configuration before scanning.");
  }
  return addresses as string[];
}

function dateEvidence(value: unknown): { iso?: string; milliseconds?: number } {
  if (typeof value !== "string" || value.length > 100) return {};
  const milliseconds = Date.parse(value);
  if (!Number.isFinite(milliseconds)) return {};
  try { return { iso: new Date(milliseconds).toISOString(), milliseconds }; } catch { return {}; }
}

function inspectTls(socket: TLSSocket, host: string, address: string, port: number): {
  tls: SecurityNetworkTlsEvidence; findings: SecurityNetworkFinding[];
} {
  const certificate = socket.getPeerCertificate();
  if (!certificate || !certificate.raw) return {
    tls: { status: "unavailable", authorized: false, reason: "Peer certificate was not provided." }, findings: [],
  };
  const findings: SecurityNetworkFinding[] = [];
  const add = (id: string, severity: SecurityNetworkFinding["severity"], evidence: string) =>
    findings.push({ id, severity, address, port, evidence });
  const from = dateEvidence(certificate.valid_from);
  const to = dateEvidence(certificate.valid_to);
  const now = Date.now();
  if (from.milliseconds !== undefined && from.milliseconds > now) {
    add("TLS_CERT_NOT_YET_VALID", "high", "TLS certificate validity has not started.");
  }
  if (to.milliseconds !== undefined && to.milliseconds < now) {
    add("TLS_CERT_EXPIRED", "high", "TLS certificate has expired.");
  }
  if (from.milliseconds === undefined || to.milliseconds === undefined ||
    from.milliseconds !== undefined && to.milliseconds !== undefined && from.milliseconds > to.milliseconds) {
    add("TLS_CERT_INVALID_DATES", "moderate", "TLS certificate validity dates could not be verified.");
  }
  let hostnameValid = false;
  try { hostnameValid = !checkServerIdentity(host, certificate); } catch { /* Invalid peer identity. */ }
  if (!hostnameValid) add("TLS_HOSTNAME_MISMATCH", "high", "TLS certificate does not match the approved host.");
  if (!socket.authorized && !findings.some(finding =>
    ["TLS_CERT_NOT_YET_VALID", "TLS_CERT_EXPIRED", "TLS_HOSTNAME_MISMATCH"].includes(finding.id))) {
    add("TLS_CERT_UNTRUSTED", "high", "TLS certificate chain is not trusted.");
  }
  const protocol = socket.getProtocol();
  return {
    tls: {
      status: findings.length ? "invalid" : "valid",
      authorized: socket.authorized && findings.length === 0,
      ...(protocol && protocol.length <= 20 ? { protocol } : {}),
      ...(from.iso ? { validFrom: from.iso } : {}),
      ...(to.iso ? { validTo: to.iso } : {}),
    }, findings,
  };
}

function probePort(host: string, address: string, port: number, checkTls: boolean,
  signal: AbortSignal): Promise<{ observation: SecurityNetworkObservation; findings: SecurityNetworkFinding[] }> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    let completed = false;
    let connected = false;
    let tlsSocket: TLSSocket | undefined;
    let socket: Socket | undefined;
    const finish = (observation?: SecurityNetworkObservation, findings: SecurityNetworkFinding[] = [], error?: Error) => {
      if (completed) return;
      completed = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", aborted);
      socket?.removeListener("connect", onConnect);
      socket?.removeListener("error", onError);
      tlsSocket?.destroy();
      socket?.destroy();
      if (error) reject(error); else resolve({ observation: observation!, findings });
    };
    const aborted = () => finish(undefined, [], cancelled(signal));
    const onError = (error: NodeJS.ErrnoException) => {
      if (connected) finish({ address, port, status: "open", tls: {
        status: "unavailable", authorized: false, reason: "TLS handshake did not complete.",
      } });
      else finish({ address, port, status: error.code === "ECONNREFUSED" ? "closed" : "filtered" });
    };
    const onConnect = () => {
      connected = true;
      if (!checkTls) return finish({ address, port, status: "open" });
      try {
        tlsSocket = connectTls({ socket: socket!, servername: isIP(host) ? undefined : host, rejectUnauthorized: false });
        tlsSocket.once("secureConnect", () => {
          try {
            const evidence = inspectTls(tlsSocket!, host, address, port);
            finish({ address, port, status: "open", tls: evidence.tls }, evidence.findings);
          } catch {
            finish({ address, port, status: "open", tls: {
              status: "unavailable", authorized: false, reason: "TLS evidence could not be inspected.",
            } });
          }
        });
        tlsSocket.once("error", () => finish({ address, port, status: "open", tls: {
          status: "unavailable", authorized: false, reason: "TLS handshake did not complete.",
        } }));
        tlsSocket.once("close", () => finish({ address, port, status: "open", tls: {
          status: "unavailable", authorized: false, reason: "TLS connection closed before verification.",
        } }));
      } catch {
        finish({ address, port, status: "open", tls: {
          status: "unavailable", authorized: false, reason: "TLS handshake could not start.",
        } });
      }
    };
    const timer = setTimeout(() => finish({ address, port, status: connected ? "open" : "filtered",
      ...(connected && checkTls ? { tls: {
        status: "unavailable" as const, authorized: false, reason: "TLS handshake timed out.",
      } } : {}) }), CONNECT_TIMEOUT_MS);
    signal.addEventListener("abort", aborted, { once: true });
    try {
      socket = createConnection({ host: address, port, family: isIP(address) });
      socket.once("connect", onConnect);
      socket.once("error", onError);
    } catch {
      finish(undefined, [], new Error("Approved security target connection could not start."));
      return;
    }
    if (signal.aborted) aborted();
  });
}

/** Probe only configured TCP ports, without application payloads or banners. */
export async function executeSecurityNetworkScan(workspaceId: string, targetId: string,
  signal?: AbortSignal): Promise<SecurityNetworkScanResult> {
  const target = targetConfigs(workspaceId).find(value => value.id === targetId);
  if (!target) throw new Error("Security target is not approved for this workspace.");
  signal?.throwIfAborted();
  const controller = new AbortController();
  const onAbort = () => controller.abort(new Error("Security scan was cancelled."));
  signal?.addEventListener("abort", onAbort, { once: true });
  const deadline = setTimeout(() => controller.abort(new Error("Security scan exceeded 120 seconds.")), SCAN_TIMEOUT_MS);
  deadline.unref();
  try {
    if (signal?.aborted) onAbort();
    const addresses = await resolveApprovedAddresses(target, controller.signal);
    const tasks = addresses.flatMap(address => target.ports.map(port => ({ address, port })));
    const results: Awaited<ReturnType<typeof probePort>>[] = new Array(tasks.length);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(MAX_CONCURRENCY, tasks.length) }, async () => {
      while (next < tasks.length) {
        controller.signal.throwIfAborted();
        const index = next++;
        const task = tasks[index];
        results[index] = await probePort(target.host, task.address, task.port,
          target.tlsPorts.includes(task.port), controller.signal);
      }
    }));
    const observations = results.map(result => result.observation);
    const findings = results.flatMap(result => result.findings);
    return {
      targetId: target.id, targetName: target.name, host: target.host, observations, findings,
      summary: {
        addresses: addresses.length,
        portsPerAddress: target.ports.length,
        open: observations.filter(observation => observation.status === "open").length,
        closed: observations.filter(observation => observation.status === "closed").length,
        filtered: observations.filter(observation => observation.status === "filtered").length,
        tlsChecked: observations.filter(observation => observation.tls).length,
        findings: findings.length,
      },
    };
  } catch (error) {
    controller.abort(new Error("Security scan failed."));
    throw error;
  } finally {
    clearTimeout(deadline);
    signal?.removeEventListener("abort", onAbort);
  }
}
