import type { Page } from "playwright";
import { accessibilityTags, collectPerformanceMetrics } from "./runner-plan";

export type RunnerQualityPolicy = {
  securityMode?: string;
  securityChecks?: string;
  performanceEnabled: boolean;
  accessibilityEnabled: boolean;
  accessibilityStandard: string;
  performanceBudgets: string;
};

export async function collectRunQuality(page: Page | undefined, policy: RunnerQualityPolicy, overrides: Record<string, unknown> = {}) {
  let metrics: Record<string, unknown> = { required: policy.performanceEnabled || overrides.performance === true };
  let accessibility: Record<string, unknown> = { required: policy.accessibilityEnabled || overrides.accessibility === true };
  let passed = true;
  if (metrics.required) {
    try {
      if (!page) throw new Error("Performance budgets require browser measurements.");
      const raw = await collectPerformanceMetrics(page);
      const budgets = JSON.parse(policy.performanceBudgets) as Record<string, number>;
      const checks = Object.entries(budgets).map(([name, maximum]) => ({ name, maximum, actual: typeof raw[name as keyof typeof raw] === "number" ? raw[name as keyof typeof raw] as number : null }));
      const budgetPassed = checks.every((check) => check.actual !== null && check.actual <= check.maximum);
      metrics = { required: true, ...raw, budgets: checks, budgetPassed };
      if (!budgetPassed) passed = false;
    } catch (error) { metrics = { required: true, error: error instanceof Error ? error.message : "Performance collection failed." }; passed = false; }
  }
  if (accessibility.required) {
    try {
      if (!page) throw new Error("Accessibility scans require browser measurements.");
      const { default: AxeBuilder } = await import("@axe-core/playwright");
      const report = await new AxeBuilder({ page }).withTags(accessibilityTags(policy.accessibilityStandard)).analyze();
      accessibility = { required: true, standard: policy.accessibilityStandard, violationCount: report.violations.length, passes: report.passes.length, incomplete: report.incomplete.length,
        violations: report.violations.map((violation) => ({ id: violation.id, impact: violation.impact, description: violation.description, help: violation.help, helpUrl: violation.helpUrl, nodes: violation.nodes.slice(0, 25).map((node) => ({ target: node.target, failureSummary: node.failureSummary })) })) };
      if (report.violations.length) passed = false;
    } catch (error) { accessibility = { required: true, error: error instanceof Error ? error.message : "Accessibility scan failed." }; passed = false; }
  }
  return { metrics, accessibility, passed };
}
