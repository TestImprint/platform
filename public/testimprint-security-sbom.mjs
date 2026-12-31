#!/usr/bin/env node
// Upload a CycloneDX JSON inventory from a trusted CI job. This is inventory
// evidence only; no vulnerability verdict is returned or inferred.
import { lstat, readFile } from "node:fs/promises";

const reportLimit = 4 * 1024 * 1024;

async function submit() {
  const [path, name, commitSha, extra] = process.argv.slice(2);
  if (!path || !name?.trim() || name.length > 100 || extra !== undefined ||
      (commitSha !== undefined && !/^[a-f0-9]{7,64}$/i.test(commitSha))) {
    throw new Error('Usage: node testimprint-security-sbom.mjs <cyclonedx.json> "<name>" [commit-sha]');
  }
  const token = process.env.TESTIMPRINT_API_KEY;
  const origin = process.env.TESTIMPRINT_API_URL ?? "";
  const base = URL.canParse(origin) ? new URL(origin) : null;
  if (!token || !base || base.protocol !== "https:" || base.username || base.password ||
      base.pathname !== "/" || base.search || base.hash) {
    throw new Error("Set TESTIMPRINT_API_URL to the HTTPS origin and supply TESTIMPRINT_API_KEY as a CI secret.");
  }

  let body;
  try {
    const file = await lstat(path);
    if (!file.isFile() || file.size > reportLimit) throw new Error();
    const raw = await readFile(path, "utf8");
    if (Buffer.byteLength(raw) > reportLimit) throw new Error();
    const report = JSON.parse(raw);
    if (!report || typeof report !== "object" || Array.isArray(report) || report.bomFormat !== "CycloneDX") throw new Error();
    body = JSON.stringify({ name, report, ...(commitSha && { commitSha }) });
  } catch {
    throw new Error("Expected a readable CycloneDX JSON file of at most 4 MiB.");
  }
  if (Buffer.byteLength(body) > reportLimit + 4096) throw new Error("The encoded request exceeds 4 MiB plus 4 KiB.");

  let response;
  try {
    response = await fetch(new URL("/api/quality/security-sboms", base), {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(30_000),
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token }, body,
    });
  } catch {
    throw new Error("SBOM upload failed. Check the TestImprint address and trusted certificate.");
  }
  if (response.status !== 201) throw new Error("TestImprint rejected the SBOM (HTTP " + response.status + ").");
  const result = await response.json().catch(() => null);
  if (!result || typeof result.id !== "string" || !/^[\w-]{1,160}$/.test(result.id) ||
      result.format !== "cyclonedx-json" || result.status !== "reported" ||
      !Number.isSafeInteger(result.total) || result.total < 0 || result.total > 2_000 ||
      (commitSha && result.commitSha !== commitSha.toLowerCase())) {
    throw new Error("TestImprint did not confirm this SBOM inventory.");
  }
  console.log(JSON.stringify({ id: result.id, status: result.status, components: result.total }));
}

try { await submit(); process.exitCode = 0; }
catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
