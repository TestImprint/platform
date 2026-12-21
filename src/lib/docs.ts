/**
 * Static map of every markdown doc, keyed by slug.
 *
 * Vite emits each document as a lazy chunk so dashboard users do not download
 * the entire documentation library. Docs still ship with the same SPA.
 * Slugs come from the file path (e.g. /docs/runs.md → "runs"). Paths with
 * subdirectories are flattened: /docs/getting-started/install.md → "getting-started-install".
 */

// Only the top-level docs/*.md files are public. Subdirectories like
// docs/superpowers/ are internal planning notes and should not ship to users.
const modules = import.meta.glob<string>("../../docs/*.md", {
  query: "?raw",
  import: "default",
});

function pathToSlug(path: string): string {
  // path: "../../docs/getting-started.md" → "getting-started"
  // path: "../../docs/index.md" → "index"
  return path
    .replace(/^\.\.\/\.\.\/docs\//, "")
    .replace(/\.md$/, "")
    .replace(/\//g, "-");
}

const docs: Record<string, () => Promise<string>> = {};
for (const [path, content] of Object.entries(modules)) {
  docs[pathToSlug(path)] = content;
}

export type DocSection = {
  label: string;
  pages: { slug: string; title: string }[];
};

export const DOC_SECTIONS: DocSection[] = [
  {
    label: "Start here",
    pages: [
      { slug: "index", title: "Welcome" },
      { slug: "getting-started", title: "Getting started" },
      { slug: "user-guide", title: "User handbook" },
      { slug: "reviewing-results", title: "Reviewing test results" },
      { slug: "troubleshooting", title: "Troubleshooting" },
      { slug: "platform-glossary", title: "Platform glossary" },
      { slug: "workflows", title: "First test & failure triage" },
      { slug: "testing-lab", title: "Testing Lab" },
    ],
  },
  {
    label: "Build",
    pages: [
      { slug: "projects", title: "Projects" },
      { slug: "flows", title: "Flows" },
      { slug: "automation-codegen", title: "Automation code generation" },
      { slug: "api-testing", title: "API testing" },
      { slug: "runner-lab", title: "Advanced journeys & file testing" },
      { slug: "testing-services", title: "Service testing & environments" },
      { slug: "test-cases", title: "Test cases" },
      { slug: "version-history", title: "Versions & frozen runs" },
      { slug: "requirements", title: "Requirements coverage" },
      { slug: "test-case-import", title: "Importing test cases" },
      { slug: "suites", title: "Suites & schedules" },
    ],
  },
  {
    label: "Run",
    pages: [
      { slug: "runs", title: "Runs & healing" },
      { slug: "snapshot-explorer", title: "Snapshot Explorer & timeline" },
      { slug: "releases", title: "Releases & test plans" },
      { slug: "devices", title: "Devices & mobile testing" },
      { slug: "device-lab", title: "Physical devices & native apps" },
      { slug: "device-setup", title: "Device setup wizard" },
      { slug: "device-studio", title: "Live Device Studio" },
      { slug: "native-quality", title: "Native quality & resilience" },
      { slug: "managed-test-data", title: "Managed test data & accounts" },
      { slug: "change-aware-selection", title: "Change-aware PR testing" },
      { slug: "environments", title: "Environments" },
      { slug: "private-locations", title: "Private locations" },
      { slug: "browser-cloud", title: "BrowserStack cloud browsers" },
      { slug: "browser-contexts", title: "Tabs, popups & frames" },
      { slug: "passkeys", title: "Passkeys & biometric adapters" },
      { slug: "quality-lab", title: "Fuzzing, coverage & quality engines" },
      { slug: "security-scan-schedules", title: "Recurring network scans" },
      { slug: "data-streams", title: "Database & streaming assertions" },
    ],
  },
  {
    label: "Collaborate",
    pages: [
      { slug: "team-studio", title: "QA board, dashboards & reports" },
      { slug: "case-library", title: "Case library" },
      { slug: "ai-studio", title: "AI Studio" },
      { slug: "automation-studio", title: "Automation Studio" },
      { slug: "update-center", title: "Appliance updates" },
      { slug: "workspaces", title: "Workspaces & teams" },
      { slug: "team-lab", title: "Reviews, field testing & evidence" },
      { slug: "integrations", title: "Integrations" },
      { slug: "defects", title: "Defect tracking" },
      { slug: "imports", title: "Importing test results" },
      { slug: "junit-reporting", title: "JUnit, Pest & PHPUnit reports" },
    ],
  },
  {
    label: "Tools",
    pages: [
      { slug: "cli", title: "Command-line interface" },
      { slug: "github-checks", title: "GitHub Checks" },
    ],
  },
  {
    label: "Reference",
    pages: [
      { slug: "api-reference", title: "API reference" },
      { slug: "events", title: "Webhook events" },
      { slug: "security", title: "Security" },
      { slug: "operations", title: "Operations & recovery" },
      { slug: "platform-ops", title: "Durable platform operations" },
      { slug: "platform-workbench", title: "Platform health & command search" },
    ],
  },
];

export async function getDoc(slug: string): Promise<string | null> {
  return Object.hasOwn(docs, slug) ? docs[slug]() : null;
}

const descriptions: Record<string, { description: string; keywords?: string }> = {
  index: { description: "Understand what TestImprint does and choose your starting point." },
  "getting-started": { description: "Create a workspace, record a flow and run your first meaningful assertion.", keywords: "quickstart beginner onboarding first test" },
  "user-guide": { description: "A practical tour of the application, from creating tests to reviewing a release.", keywords: "handbook manual navigation iphone browserstack documentation" },
  "reviewing-results": { description: "Read a run, inspect snapshots and decide what needs attention.", keywords: "failure screenshot timeline passed failed quality verdict healing review" },
  troubleshooting: { description: "Find the next step when signing in, running tests or connecting a device fails.", keywords: "help error auth 500 login stuck unavailable problem" },
  "platform-glossary": { description: "The terms you will meet in flows, suites, releases and execution evidence.", keywords: "definitions terminology meaning" },
  flows: { description: "Record, edit and organize repeatable browser journeys.", keywords: "recorder selectors assertions" },
  "api-testing": { description: "Send requests, capture values and assert the response.", keywords: "http rest headers json" },
  runs: { description: "Follow execution, investigate failures and review suggested heals." },
  "snapshot-explorer": { description: "Inspect captured DOM state before and after each action.", keywords: "dom cypress screenshot failure timeline compare" },
  suites: { description: "Group flows, choose a test matrix and schedule recurring checks.", keywords: "schedule batch regression" },
  devices: { description: "Check responsive layouts using browser emulation profiles.", keywords: "iphone android phone viewport mobile emulation" },
  "device-lab": { description: "Connect Android and iOS hardware, simulators and cloud devices.", keywords: "iphone ipad ios android phone physical appium" },
  "device-setup": { description: "Check device prerequisites and diagnose connection setup.", keywords: "iphone ios android appium xcode adb" },
  "browser-cloud": { description: "Configure BrowserStack targets, Local Testing and cloud session evidence.", keywords: "browserstack remote windows mac desktop" },
  "junit-reporting": { description: "Import and export JUnit, Pest and PHPUnit test results.", keywords: "reporter java php skipped report" },
  "automation-codegen": { description: "Review and download runnable Playwright, JUnit, Pest and Appium projects.", keywords: "export code generation typescript java php automation" },
  "quality-lab": { description: "Explore fuzzing, mutations, source coverage, localization and security assessments.", keywords: "pest stryker zap pairwise rollback security dashboard findings remediation vulnerabilities npm audit SARIF Nessus HAR response checks scans evidence" },
  "security-scan-schedules": { description: "Schedule approved network scans on a self-hosted workspace.", keywords: "security network scan schedule ports tls approved targets" },
  "data-streams": { description: "Verify database state and realtime protocol messages.", keywords: "postgres sqlite websocket sse grpc graphql sql" },
  "platform-ops": { description: "Review Git sync, deliveries, workers, backups and synthetic monitoring.", keywords: "vault secrets slo restore webhook fleet" },
  "platform-workbench": { description: "Check platform health and find the advanced testing workspaces." },
  workspaces: { description: "Invite teammates and understand workspace roles and permissions.", keywords: "owner admin editor viewer invite api keys access permissions" },
  environments: { description: "Choose application URLs and manage runtime variables and secrets.", keywords: "password credentials staging production configuration" },
  integrations: { description: "Configure notifications and connect your team's tools.", keywords: "slack email discord pagerduty webhook notifications" },
  releases: { description: "Organize release plans and review the evidence behind a release gate.", keywords: "quality approval readiness test plan requirements" },
  "test-cases": { description: "Track manual and automated cases in one workspace.", keywords: "priority tags coverage tests" },
  "private-locations": { description: "Run against applications reachable from your own connector.", keywords: "network vpn firewall local intranet runner" },
};

export function listDocs(): { slug: string; title: string; section: string; description?: string; keywords?: string }[] {
  // Flat list for search; titles come from DOC_SECTIONS
  const sectionMap = new Map<string, string>();
  for (const section of DOC_SECTIONS) {
    for (const page of section.pages) sectionMap.set(page.slug, page.title);
  }
  return Object.keys(docs).map((slug) => ({
    slug,
    title: sectionMap.get(slug) ?? slug,
    section: DOC_SECTIONS.find((section) => section.pages.some((page) => page.slug === slug))?.label || "Reference",
    ...descriptions[slug],
  }));
}

/** Metadata search keeps the large reference articles lazy until a reader opens one. */
export function searchDocs(query: string) {
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean).slice(0, 12);
  return listDocs().filter((doc) => terms.every((term) => `${doc.title} ${doc.slug} ${doc.description || ""} ${doc.keywords || ""} ${doc.section}`.toLowerCase().includes(term))).sort((a, b) => Number(b.title.toLowerCase().includes(query.toLowerCase().trim())) - Number(a.title.toLowerCase().includes(query.toLowerCase().trim())) || a.title.localeCompare(b.title));
}

/** Pull a friendly title out of a doc's first H1, falling back to the slug. */
export function getDocTitle(slug: string, content?: string): string {
  if (!content) return DOC_SECTIONS.flatMap((section) => section.pages).find((page) => page.slug === slug)?.title || slug;
  const match = content.match(/^#\s+(.+)$/m);
  return match ? match[1].trim() : slug;
}
