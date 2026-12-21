import type { SecurityCheck } from "./security-policy";

export const assessmentRules: Record<SecurityCheck, {
  title: string;
  severity: "high" | "moderate" | "low";
  remediation: string;
}> = {
  https: {
    title: "HTTPS",
    severity: "high",
    remediation: "Serve this endpoint over HTTPS and verify redirects, certificates and mixed content in the original environment.",
  },
  nosniff: {
    title: "Content type protection",
    severity: "moderate",
    remediation: "Set X-Content-Type-Options to nosniff on the affected responses.",
  },
  csp: {
    title: "Content Security Policy",
    severity: "moderate",
    remediation: "Add an enforced Content-Security-Policy suited to the page, then review its directives and test the page.",
  },
  referrer: {
    title: "Referrer policy",
    severity: "low",
    remediation: "Set an explicit Referrer-Policy appropriate for the page and review outbound navigation.",
  },
  hsts: {
    title: "Strict transport security",
    severity: "moderate",
    remediation: "Serve the site over HTTPS and set Strict-Transport-Security with a positive max-age after checking HTTPS coverage.",
  },
  framing: {
    title: "Frame restrictions",
    severity: "moderate",
    remediation: "Restrict framing with an enforced CSP frame-ancestors directive or X-Frame-Options, then test intended embeds.",
  },
  coop: {
    title: "Opener isolation",
    severity: "low",
    remediation: "Consider Cross-Origin-Opener-Policy: same-origin on pages that do not require cross-origin opener access.",
  },
  "no-store": {
    title: "Prevent response storage",
    severity: "moderate",
    remediation: "For responses containing sensitive data, use Cache-Control: no-store and verify required application caching behavior.",
  },
};

export const assessmentProfiles = {
  web: {
    label: "Web application",
    description: "Review captured pages and API responses for transport, content and browser isolation controls.",
    checks: ["https", "nosniff", "csp", "referrer", "hsts", "framing", "coop"] as SecurityCheck[],
    requiresDocument: true,
  },
  api: {
    label: "API",
    description: "Review captured API responses for transport and content controls.",
    checks: ["https", "nosniff", "hsts"] as SecurityCheck[],
    requiresDocument: false,
  },
  sensitive: {
    label: "Sensitive application",
    description: "Review web and API controls, including storage restrictions for sensitive responses.",
    checks: ["https", "nosniff", "csp", "referrer", "hsts", "framing", "coop", "no-store"] as SecurityCheck[],
    requiresDocument: false,
  },
} as const;
export type AssessmentProfile = keyof typeof assessmentProfiles;

export const assessmentRuleId = (check: SecurityCheck) => "Response check · " + assessmentRules[check].title;
export const assessmentCheckForId = (id: string): SecurityCheck | undefined =>
  (Object.keys(assessmentRules) as SecurityCheck[]).find(check => assessmentRuleId(check) === id);
