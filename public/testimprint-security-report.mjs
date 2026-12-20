#!/usr/bin/env node
// Submit an existing JSON report to TestImprint from a trusted CI job.
// Exit 0 for passed/reported, 1 for a failed threshold, 2 for an input or delivery error.
import { readFile, stat } from "node:fs/promises";

async function submit() {
  const [format, path, name, commitSha] = process.argv.slice(2);
  if (!["npm-audit", "sarif"].includes(format) || !path || !name?.trim() || name.length > 100 ||
      (commitSha !== undefined && !/^[0-9a-f]{7,64}$/i.test(commitSha))) {
    throw new Error('Usage: node testimprint-security-report.mjs <npm-audit|sarif> <report.json> "<name>" [commit-sha]');
  }
  const token = process.env.TESTIMPRINT_API_KEY;
  const origin = process.env.TESTIMPRINT_API_URL ?? "";
  const base = URL.canParse(origin) ? new URL(origin) : null;
  if (!token || !base || base.protocol !== "https:" || base.username || base.password ||
      base.pathname !== "/" || base.search || base.hash) {
    throw new Error("Set TESTIMPRINT_API_URL to the HTTPS origin and supply TESTIMPRINT_API_KEY as a CI secret.");
  }
  let report;
  try {
    const size = await stat(path);
    if (!size.isFile() || size.size > 4 * 1024 * 1024) throw new Error();
    report = JSON.parse(await readFile(path, "utf8"));
  } catch {
    throw new Error("Expected a readable JSON report of at most 4 MiB.");
  }

  let response;
  try {
    response = await fetch(new URL("/api/quality/security-reports", base), {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(30_000),
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
      body: JSON.stringify({ format, name, report, commitSha }),
    });
  } catch {
    throw new Error("Report upload failed. Check the TestImprint address and trusted certificate.");
  }
  if (response.status !== 201) throw new Error("TestImprint rejected the report (HTTP " + response.status + ").");
  const result = await response.json().catch(() => null);
  if (!result || !["passed", "reported", "failed"].includes(result.status) ||
      result.format !== format || !Number.isSafeInteger(result.total) || result.total < 0 ||
      !Number.isSafeInteger(result.blocking) || result.blocking < 0 || result.blocking > result.total ||
      !["report", "low", "moderate", "high", "critical"].includes(result.threshold) ||
      result.status !== (result.threshold === "report" ? "reported" : result.blocking ? "failed" : "passed") ||
      (commitSha && result.commitSha !== commitSha.toLowerCase())) {
    throw new Error("TestImprint did not return a valid security decision for this submission.");
  }
  console.log(JSON.stringify({ status: result.status, threshold: result.threshold, total: result.total, blocking: result.blocking }));
  return result.status === "failed" ? 1 : 0;
}

try {
  process.exitCode = await submit();
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
