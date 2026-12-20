export type PlatformCheck = { code: string; label: string; description: string };

/** Only checks that block a strict export belong in the preview. */
export function platformChecksForPolicy(policy: Record<string, unknown>): PlatformCheck[] {
  const checks: PlatformCheck[] = [];
  if (policy.requireVisualApproval) {
    const threshold = typeof policy.visualThreshold === "number"
      ? new Intl.NumberFormat("en", { style: "percent", maximumSignificantDigits: 6 }).format(policy.visualThreshold)
      : "the visual threshold";
    checks.push({
      code: "VISUAL_APPROVAL", label: "Visual approval",
      description: `Screenshot differences above ${threshold} require approval.`,
    });
  }
  if (policy.accessibilityEnabled) checks.push({
    code: "ACCESSIBILITY", label: "Accessibility",
    description: "Checks pages for violations of the workspace accessibility standard.",
  });
  if (policy.performanceEnabled) checks.push({
    code: "PERFORMANCE_BUDGETS", label: "Performance budgets",
    description: "Compares page timings and transfer sizes with the configured limits.",
  });
  if (policy.autoQuarantine) checks.push({
    code: "AUTO_QUARANTINE", label: "Automatic quarantine",
    description: "Quarantines runs that the workspace identifies as flaky.",
  });
  const limit = Number(policy.retryLimit || 0);
  if (limit > 0) {
    const retries = `${limit} ${limit === 1 ? "retry" : "retries"}`;
    checks.push({
      code: "RETRY_POLICY", label: "Retry policy",
      description: policy.retryOnlyFlaky
        ? `Allows up to ${retries}. Once enough history exists, only flaky failures qualify.`
        : `Allows up to ${retries} for all eligible failures.`,
    });
  }
  return checks;
}
