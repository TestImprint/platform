import "dotenv/config";
import { createHash, randomBytes } from "node:crypto";
import { parseArgs } from "node:util";
import bcrypt from "bcryptjs";
import { prisma } from "../../src/server/db";
import { captureFlowRevision, captureFragmentRevision, captureTestCaseRevision, freezeFlowDefinition, freezeRunEnvironment, readExecutionDefinition } from "../../src/server/definitions";
import { resolveDeviceProfile } from "../../src/server/device-profiles";
import { encryptSecret } from "../../src/server/secret-crypto";
import { readStoredImage } from "../../src/server/screenshot-storage";
import type { FlowStep } from "../../src/lib/runner/types";
import type { SampleContext } from "./types";
import { createSampleEvidence } from "./evidence";
import { seedReleaseSamples } from "./releases";
import { seedQualitySamples } from "./quality";

const { values } = parseArgs({ options: { email: { type: "string", default: "local-tester@testimprint.test" }, workspace: { type: "string" }, "skip-images": { type: "boolean", default: false } } });
const DAY = 86_400_000;
const baseUrl = "https://storefront.example.test";
const note = "Synthetic sample data for exploring TestImprint. No real customer, payment, execution, or external tracker activity.";

async function main() {
  const account = await prisma.user.findUnique({ where: { email: values.email }, select: { id: true, email: true } });
  if (!account) throw new Error("Sample target account does not exist. Pass --email for an existing account.");
  const user = { id: account.id, email: account.email };
  const memberships = await prisma.workspaceMember.findMany({ where: { userId: user.id, role: { in: ["owner", "admin"] }, ...(values.workspace ? { workspaceId: values.workspace } : {}) }, include: { workspace: { select: { name: true } } } });
  if (memberships.length !== 1) throw new Error("Choose exactly one managed workspace with --workspace <id>.");
  const membership = memberships[0], workspaceId = membership.workspaceId;
  const id = (key: string) => `c${createHash("sha256").update(`testimprint-samples-v1:${workspaceId}:${key}`).digest("hex").slice(0, 24)}`;
  const marker = await prisma.auditEvent.findUnique({ where: { id: id("complete") } });
  if (marker) { console.log(JSON.stringify({ alreadySeeded: true, workspace: membership.workspace.name, ...JSON.parse(marker.metadata) }, null, 2)); return; }
  const now = new Date();
  const ctx: SampleContext = { workspaceId, userId: user.id, now, id, members: { qa: id("member:qa"), engineer: id("member:engineer"), viewer: id("member:viewer") }, flows: {}, cases: {}, suites: {}, environments: {}, profiles: {}, runs: {} };
  if (!values["skip-images"]) {
    if (process.env.ARTIFACT_STORAGE_PROVIDER?.toLowerCase() === "s3") throw new Error("Sample images are local fixtures. Set ARTIFACT_STORAGE_PROVIDER=local for this command.");
    ctx.artifacts = await createSampleEvidence(workspaceId, id);
  }
  const password = await bcrypt.hash(randomBytes(32).toString("base64url"), 10);
  const ago = (days: number) => new Date(now.getTime() - days * DAY);
  const summary = await prisma.$transaction(async (tx) => {
    if (await tx.auditEvent.findUnique({ where: { id: id("complete") } })) throw new Error("This sample set was populated concurrently. Run the command again to inspect the existing result.");
    for (const [key, name, role] of [["qa", "Maya Chen · Sample QA", "editor"], ["engineer", "Jordan Lee · Sample Engineer", "editor"], ["viewer", "Alex Rivera · Sample Stakeholder", "viewer"]] as const) {
      await tx.user.upsert({ where: { id: ctx.members[key] }, update: {}, create: { id: ctx.members[key], name, email: `sample-${key}-${workspaceId.slice(-8)}@testimprint.test`, password, workspace: membership.workspace.name } });
      await tx.workspaceMember.upsert({ where: { workspaceId_userId: { workspaceId, userId: ctx.members[key] } }, update: {}, create: { id: id(`membership:${key}`), workspaceId, userId: ctx.members[key], role, invitedById: user.id, joinedAt: ago(40) } });
    }
    for (const [key, label] of [["staging", "Sample · Staging"], ["preview", "Sample · Preview"], ["production", "Sample · Production"]]) {
      const environment = await tx.environment.upsert({ where: { id: id(`env:${key}`) }, update: {}, create: { id: id(`env:${key}`), workspaceId, name: `sample-${key}`, label, baseUrl: `https://${key}.storefront.example.test`, isDefault: false, createdAt: ago(40) } });
      ctx.environments[key] = environment.id;
      for (const [name, value, secret] of [["TEST_USER_EMAIL", "buyer@example.test", false], ["API_BASE_URL", `https://api.${key}.storefront.example.test`, false], ["API_TOKEN", "sample-only-not-a-real-api-token", true], ["TEST_PASSWORD", "sample-only-not-a-real-password", true]] as const) {
        await tx.environmentVariable.upsert({ where: { environmentId_key: { environmentId: environment.id, key: name } }, update: {}, create: { id: id(`env:${key}:${name}`), environmentId: environment.id, key: name, value: secret ? encryptSecret(value) : value, isSecret: secret } });
      }
    }
    const profiles = [
      ["phone", "Sample · iPhone / Safari", { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Version/17.4 Mobile/15E148 Safari/604.1", locale: "en-US", timezoneId: "America/New_York" }],
      ["android", "Sample · Android / Chrome", { viewport: { width: 412, height: 915 }, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true, locale: "en-US", timezoneId: "America/Los_Angeles" }],
      ["tablet", "Sample · Tablet / French", { viewport: { width: 820, height: 1180 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: "fr-FR", timezoneId: "Europe/Paris" }],
      ["desktop", "Sample · Desktop / Dark", { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false, locale: "en-US", timezoneId: "UTC", colorScheme: "dark" }],
    ] as const;
    for (const [key, name, config] of profiles) { const profile = await tx.deviceProfile.upsert({ where: { id: id(`profile:${key}`) }, update: {}, create: { id: id(`profile:${key}`), workspaceId, name, config: JSON.stringify(config), createdAt: ago(35) } }); ctx.profiles[key] = profile.id; }
    const datasets = [
      ["buyers", "Sample · Customer personas", [{ EMAIL: "new.buyer@example.test", NAME: "New buyer", LOCALE: "en-US", CURRENCY: "USD" }, { EMAIL: "returning.buyer@example.test", NAME: "Returning buyer", LOCALE: "en-GB", CURRENCY: "GBP" }, { EMAIL: "acheteur@example.test", NAME: "French buyer", LOCALE: "fr-FR", CURRENCY: "EUR" }]],
      ["payments", "Sample · Payment outcomes", [{ CARD: "4242424242424242", OUTCOME: "approved", COUPON: "WELCOME10" }, { CARD: "4000000000000002", OUTCOME: "declined", COUPON: "" }, { CARD: "4000002500003155", OUTCOME: "authentication_required", COUPON: "VIP20" }]],
    ] as const;
    for (const [key, name, rows] of datasets) await tx.testDataSet.upsert({ where: { id: id(`dataset:${key}`) }, update: {}, create: { id: id(`dataset:${key}`), workspaceId, userId: user.id, name, columns: JSON.stringify(Object.keys(rows[0])), rows: JSON.stringify(rows), rowCount: rows.length, createdAt: ago(35) } });
    const step = (key: string, index: number, action: string, selector: string, value?: string, extras: Partial<FlowStep> = {}): FlowStep => ({ id: `${key}-${index}`, action, selector, value, tag_name: action === "input" ? "input" : action === "click" ? "button" : "body", timestamp: ago(35).getTime() + index * 1000, url: `${baseUrl}/${key}`, source: "demo", ...extras });
    const api = (key: string, index: number, method: "GET" | "POST", url: string, body?: string): FlowStep => step(key, index, "api", "", undefined, { api: { method, url, headers: { Authorization: "Bearer {{API_TOKEN}}" }, ...(body ? { body } : {}), assertions: { status: method === "POST" ? 201 : 200, json: [{ path: "$.id", operator: "exists" }], schema: { type: "object", required: ["id"], properties: { id: { type: "string" } } } }, captures: [{ name: "ORDER_ID", path: "$.id", secret: false }] } });
    const catalog: Record<string, { title: string; steps: FlowStep[] }> = {
      login: { title: "Sign in and reach the account dashboard", steps: [step("login", 0, "navigate", "", `${baseUrl}/login`), step("login", 1, "input", "#email", "{{TEST_USER_EMAIL}}"), step("login", 2, "input", "#password", "{{TEST_PASSWORD}}", { sensitive: true }), step("login", 3, "click", "[data-testid='sign-in']"), step("login", 4, "assert", "[data-testid='account-greeting']", "Welcome back", { assertion_type: "text_contains" })] },
      signup: { title: "Create a new customer account", steps: [step("signup", 0, "navigate", "", `${baseUrl}/signup`), step("signup", 1, "input", "#name", "{{NAME}}"), step("signup", 2, "input", "#email", "{{EMAIL}}"), step("signup", 3, "input", "#password", "{{TEST_PASSWORD}}", { sensitive: true }), step("signup", 4, "click", "[data-testid='create-account']"), step("signup", 5, "assert", "[data-testid='welcome-panel']")] },
      search: { title: "Search and filter the product catalog", steps: [step("search", 0, "navigate", "", `${baseUrl}/catalog`), step("search", 1, "input", "#search", "daypack"), step("search", 2, "keypress", "#search", "Enter"), step("search", 3, "click", "[data-testid='filter-in-stock']"), step("search", 4, "assert", "[data-testid='product-results']", "Trail daypack", { assertion_type: "text_contains" })] },
      checkout: { title: "Complete checkout with standard shipping", steps: [step("checkout", 0, "navigate", "", `${baseUrl}/checkout`), step("checkout", 1, "select", "#shipping", "standard"), step("checkout", 2, "input", "#address", "42 Sample Street"), step("checkout", 3, "click", "[data-testid='continue-payment']"), step("checkout", 4, "click", "[data-testid='place-order']"), step("checkout", 5, "assert", "[data-testid='order-confirmation']", "Thank you", { assertion_type: "text_contains" })] },
      payment: { title: "Declined payment preserves the shopping cart", steps: [step("payment", 0, "navigate", "", `${baseUrl}/checkout/payment`), step("payment", 1, "input", "#card-number", "4000000000000002", { sensitive: true }), step("payment", 2, "click", "[data-testid='pay-now']"), step("payment", 3, "assert", "[role='alert']", "Payment declined", { assertion_type: "text_contains" }), step("payment", 4, "assert", "[data-testid='cart-count']", "2", { assertion_type: "text_equals" })] },
      cart: { title: "Update quantities and apply a discount", steps: [step("cart", 0, "navigate", "", `${baseUrl}/cart`), step("cart", 1, "input", "[data-testid='quantity']", "2"), step("cart", 2, "input", "#coupon", "WELCOME10"), step("cart", 3, "click", "[data-testid='apply-coupon']"), step("cart", 4, "assert", "[data-testid='discount-total']", "10%", { assertion_type: "text_contains" })] },
      profile: { title: "Save customer notification preferences", steps: [step("profile", 0, "navigate", "", `${baseUrl}/account/preferences`), step("profile", 1, "select", "#language", "fr-FR"), step("profile", 2, "click", "#email-notifications", "checked"), step("profile", 3, "click", "[data-testid='save-preferences']"), step("profile", 4, "assert", "[role='status']", "Preferences saved", { assertion_type: "text_contains" })] },
      ordersApi: { title: "API · Create and retrieve an order", steps: [api("orders", 0, "POST", "{{API_BASE_URL}}/orders", '{"productId":"trail-daypack","quantity":1}'), api("orders", 1, "GET", "{{API_BASE_URL}}/orders/{{ORDER_ID}}"), api("orders", 2, "GET", "{{API_BASE_URL}}/orders/{{ORDER_ID}}/shipment")] },
      inventoryApi: { title: "API · Verify stock and availability", steps: [api("inventory", 0, "GET", "{{API_BASE_URL}}/inventory/trail-daypack"), api("inventory", 1, "GET", "{{API_BASE_URL}}/products/trail-daypack")] },
      hybrid: { title: "API + UI · Create an order then view its receipt", steps: [api("hybrid", 0, "POST", "{{API_BASE_URL}}/orders", '{"productId":"insulated-bottle","quantity":1}'), step("hybrid", 1, "navigate", "", `${baseUrl}/orders/{{ORDER_ID}}`), step("hybrid", 2, "assert", "[data-testid='receipt-total']", "$34.56", { assertion_type: "text_contains" })] },
    };
    for (const [key, flow] of Object.entries(catalog)) {
      const stored = await tx.flow.upsert({ where: { id: id(`flow:${key}`) }, update: {}, create: { id: id(`flow:${key}`), workspaceId, userId: user.id, name: `Sample · ${flow.title}`, source: "demo", steps: JSON.stringify(flow.steps), stepCount: flow.steps.length, createdAt: ago(40) } });
      ctx.flows[key] = { id: stored.id, name: stored.name, steps: JSON.parse(stored.steps) };
      await captureFlowRevision(tx, workspaceId, stored.id, user.id);
    }
    // A deliberate source revision makes compare/restore useful immediately.
    const changedProfile = ctx.flows.profile.steps.map((entry) => entry.id === "profile-3" ? { ...entry, selector: "[data-testid='save-notification-preferences']" } : entry);
    await tx.flow.update({ where: { id: ctx.flows.profile.id }, data: { steps: JSON.stringify(changedProfile) } });
    ctx.flows.profile.steps = changedProfile;
    await captureFlowRevision(tx, workspaceId, ctx.flows.profile.id, ctx.members.engineer);
    for (const [key, name, steps] of [
      ["consent", "Sample · Accept privacy consent", [step("consent", 0, "click", "[data-testid='accept-cookies']")]],
      ["cleanup", "Sample · Clear the sample cart", [step("cleanup", 0, "navigate", "", `${baseUrl}/cart`), step("cleanup", 1, "click", "[data-testid='clear-cart']")]],
      ["account", "Sample · Check signed-in account", [step("account", 0, "assert", "[data-testid='account-menu']")]],
    ] as const) {
      const fragment = await tx.flowFragment.upsert({ where: { id: id(`fragment:${key}`) }, update: {}, create: { id: id(`fragment:${key}`), workspaceId, userId: user.id, name, description: note, steps: JSON.stringify(steps), createdAt: ago(35) } });
      await captureFragmentRevision(tx, workspaceId, fragment.id, user.id);
    }
    // Composition is attached to one flow so existing snapshot hashes stay consistent.
    await tx.flow.update({ where: { id: ctx.flows.cart.id }, data: { fragmentIds: JSON.stringify([id("fragment:consent")]), teardownSteps: JSON.stringify([step("cart-cleanup", 0, "navigate", "", `${baseUrl}/catalog`)]), networkMocks: JSON.stringify([{ url: "**/recommendations", method: "GET", status: 200, body: { products: [] } }]) } });
    await captureFlowRevision(tx, workspaceId, ctx.flows.cart.id, user.id);
    const manualCases = [
      ["manual", "Review order totals and shipping copy", "Review the summary before placing an order", "Subtotal, shipping, taxes, discounts, and total match the cart"],
      ["keyboard", "Complete checkout using only the keyboard", "Navigate form controls using Tab, Shift+Tab, and Enter", "Focus remains visible and every control is reachable"],
      ["a11y", "Screen reader announces payment validation", "Submit the payment form with missing required fields", "The error summary and each invalid field are announced"],
      ["mobile", "Review the checkout on a phone", "Open checkout at 390 × 844 and rotate the viewport", "Order summary and primary action fit without horizontal scrolling"],
      ["refund", "Issue a partial refund from the support console", "Refund one item from an order containing two products", "Refund total and remaining order balance are correct"],
      ["emptyCart", "Display an accessible empty cart state", "Remove every product from the cart", "An empty state, next step, and accessible heading are shown"],
      ["stale", "Confirm delivery messaging matches the accepted policy", "Verify the delivery promise says 3–5 business days", "The product page and checkout show the same delivery window"],
      ["draft", "Review gift wrapping options", "Choose gift wrapping before checkout", "Gift wrapping is itemized in the total"],
      ["archived", "Legacy coupon banner behavior", "Open the retired promotional campaign", "Legacy behavior retained for historical reference"],
    ];
    const caseEntries: Array<{ key: string; title: string; instruction: string; expected: string; flowKey?: string }> = [
      ...Object.entries(catalog).map(([key, flow]) => ({ key, title: flow.title, flowKey: key, instruction: `Execute ${flow.title.toLowerCase()}`, expected: "All assertions and required quality gates pass" })),
      ...manualCases.map(([key, title, instruction, expected]) => ({ key, title, instruction, expected })),
    ];
    for (const [index, entry] of caseEntries.entries()) {
      const tc = await tx.testCase.upsert({ where: { id: id(`case:${entry.key}`) }, update: {}, create: { id: id(`case:${entry.key}`), workspaceId, userId: user.id, title: `Sample · ${entry.title}`, description: note, status: entry.key === "draft" ? "draft" : entry.key === "archived" ? "archived" : "active", priority: ["checkout", "payment", "login"].includes(entry.key) ? "critical" : index % 3 === 0 ? "high" : "medium", severity: ["checkout", "payment"].includes(entry.key) ? "Critical" : "Normal", type: entry.key === "a11y" ? "Usability" : "Functional", layer: entry.flowKey?.includes("Api") ? "API" : "E2E", behavior: entry.key === "payment" ? "Negative" : "Positive", automationStatus: entry.flowKey ? "Automated" : "Not automated", tags: JSON.stringify(["sample", "storefront", entry.flowKey?.includes("Api") ? "api" : entry.flowKey ? "browser" : "manual", entry.key]), flowId: entry.flowKey ? ctx.flows[entry.flowKey].id : null, externalId: `testimprint-sample-v1:${entry.key}`, isFlaky: entry.key === "search", preConditions: "Use synthetic customer data in the Sample Staging environment. This is a fictional demonstration.", postConditions: "Leave the sample cart and account in their original state.", createdAt: ago(35), steps: { create: [ { id: id(`case-step:${entry.key}:0`), position: 0, instruction: "Prepare the sample customer, environment, and test data", expectedResult: "Required sample fixtures are available" }, { id: id(`case-step:${entry.key}:1`), position: 1, instruction: entry.instruction, expectedResult: entry.expected }, { id: id(`case-step:${entry.key}:2`), position: 2, instruction: "Record the observed result and clean up the sample state", expectedResult: "Evidence is captured and no real customer data is used" } ] } } });
      ctx.cases[entry.key] = { id: tc.id, flowKey: entry.flowKey };
      await captureTestCaseRevision(tx, workspaceId, tc.id, user.id);
    }
    for (const [key, label, flowKeys, config] of [
      ["smoke", "Sample · Critical storefront smoke", ["login", "checkout", "ordersApi"], { browsers: ["chromium"], environmentIds: [ctx.environments.staging], maxAttempts: 2 }],
      ["regression", "Sample · Full customer regression", ["login", "signup", "search", "cart", "checkout", "payment", "profile", "hybrid"], { browsers: ["chromium", "firefox", "webkit"], maxRuns: 100, environmentIds: [ctx.environments.staging] }],
      ["api", "Sample · Order and inventory API contracts", ["ordersApi", "inventoryApi"], { browsers: ["chromium"], environmentIds: [ctx.environments.staging], dataSetId: id("dataset:buyers") }],
      ["mobile", "Sample · Mobile checkout matrix", ["checkout", "payment", "cart"], { browsers: ["chromium", "webkit"], deviceProfileIds: [ctx.profiles.phone, ctx.profiles.android, ctx.profiles.tablet], environmentIds: [ctx.environments.preview], maxRuns: 50 }],
    ] as const) {
      const suite = await tx.suite.upsert({ where: { id: id(`suite:${key}`) }, update: {}, create: { id: id(`suite:${key}`), workspaceId, userId: user.id, name: label, description: note, executionConfig: JSON.stringify(config), createdAt: ago(35) } });ctx.suites[key] = suite.id;
      for (const [position, flowKey] of flowKeys.entries()) await tx.suiteFlow.upsert({ where: { suiteId_flowId: { suiteId: suite.id, flowId: ctx.flows[flowKey].id } }, update: {}, create: { id: id(`suite-flow:${key}:${flowKey}`), suiteId: suite.id, flowId: ctx.flows[flowKey].id, position } });
    }
    const frozen = new Map<string, Awaited<ReturnType<typeof freezeFlowDefinition>>>();
    for (const [key, flow] of Object.entries(ctx.flows)) frozen.set(key, await freezeFlowDefinition(tx, workspaceId, flow.id, user.id));
    await tx.definitionRevision.updateMany({ where: { workspaceId, entityId: { in: [...Object.values(ctx.flows).map((f) => f.id), ...Object.values(ctx.cases).map((c) => c.id), ...["consent", "cleanup", "account"].map((key) => id(`fragment:${key}`))] } }, data: { createdAt: ago(35) } });
    const envSnapshots = new Map<string, string>();
    for (const [key, environmentId] of Object.entries(ctx.environments)) envSnapshots.set(key, await freezeRunEnvironment(tx, workspaceId, environmentId));
    const deviceProfiles = new Map<string, Awaited<ReturnType<typeof resolveDeviceProfile>>>();
    deviceProfiles.set("default", await resolveDeviceProfile(tx, workspaceId));
    for (const [key, profileId] of Object.entries(ctx.profiles)) deviceProfiles.set(key, await resolveDeviceProfile(tx, workspaceId, profileId));
    async function run(key: string, flowKey: string, status: "passed" | "failed" | "error", days: number, options: { browser?: string; profile?: string; environment?: string; retryOf?: string; visual?: "pending" | "approved"; accessibility?: boolean; performance?: boolean; quarantined?: boolean; healed?: boolean } = {}) {
      const flow = ctx.flows[flowKey], snapshot = frozen.get(flowKey)!, definition = readExecutionDefinition(snapshot.executionDefinition)!;
      const createdAt = ago(days), duration = 1800 + (key.length * 317) % 12000, finishedAt = new Date(createdAt.getTime() + duration);
      const environment = options.environment || "staging", profile = deviceProfiles.get(options.profile || "default")!;
      const browserChecks = definition.steps.some((step) => step.action !== "api");
      const report = { required: true, navigation: 430, domContentLoaded: 600, load: 880, lcp: options.performance ? 4200 : 1400, cls: options.performance ? 0.19 : 0.02, fcp: 700, ttfb: 120, budgetPassed: !options.performance, budgets: [{ name: "lcp", maximum: 2500, actual: options.performance ? 4200 : 1400 }, { name: "cls", maximum: 0.1, actual: options.performance ? 0.19 : 0.02 }] };
      const accessibility = { required: true, standard: "wcag2aa", violationCount: options.accessibility ? 2 : 0, passes: 43, incomplete: 0, violations: options.accessibility ? [{ id: "label", impact: "critical", description: "Sample shipping input has no accessible label", help: "Form elements must have labels", helpUrl: "https://dequeuniversity.com/rules/axe/4.11/label", nodes: [{ target: ["#shipping-instructions"], failureSummary: "Add an accessible label to the sample input." }] }, { id: "color-contrast", impact: "serious", description: "Sample helper text has insufficient contrast", help: "Elements must meet minimum color contrast ratio thresholds", helpUrl: "https://dequeuniversity.com/rules/axe/4.11/color-contrast", nodes: [{ target: [".delivery-hint"], failureSummary: "Increase the contrast of the delivery text." }] }] : [] };
      const entry = await tx.run.upsert({ where: { id: id(`run:${key}`) }, update: {}, create: { id: id(`run:${key}`), workspaceId, userId: user.id, flowId: flow.id, suiteId: ctx.suites[flowKey.includes("Api") ? "api" : "regression"], status, targetUrl: `https://${environment}.storefront.example.test`, environment, environmentId: ctx.environments[environment], browser: options.browser || "chromium", ...snapshot, ...profile, environmentSnapshot: envSnapshots.get(environment), triggerSource: "sample", executionMode: "cloud", duration, createdAt, finishedAt, qualityFinalizedAt: new Date(finishedAt.getTime() + 300), attempt: options.retryOf ? 2 : 1, maxAttempts: options.retryOf || key === "searchFlakyRoot" ? 2 : 1, retryOfId: options.retryOf ? ctx.runs[options.retryOf] : null, visualReviewStatus: options.visual || "not_required", parameters: JSON.stringify({ sample: true, fixture: "storefront-v1", EMAIL: "buyer@example.test", NAME: "Sample Buyer", __testimprint: { accessibility: browserChecks, performance: browserChecks } }), metrics: JSON.stringify(!browserChecks ? { required: false } : status === "error" ? { required: true, error: "Sample navigation error prevented browser measurements" } : report), accessibility: JSON.stringify(!browserChecks ? { required: false } : status === "error" ? { required: true, error: "Sample navigation error prevented browser measurements" } : accessibility), quarantined: options.quarantined ?? false } });
      ctx.runs[key] = entry.id;
      const failAt = status === "error" ? 0 : status === "failed" ? Math.max(1, definition.steps.length - 2) : -1;
      for (const [index, s] of definition.steps.entries()) {
        const stepStatus = index > failAt && failAt >= 0 ? "skipped" : index === failAt ? "failed" : options.healed && index === 3 ? "healed" : "passed";
        const apiPassed = stepStatus !== "failed";
        const apiResult = s.api && stepStatus !== "skipped" ? { method: s.api.method, url: s.api.url.replaceAll("{{API_BASE_URL}}", `https://api.${environment}.storefront.example.test`).replaceAll("{{ORDER_ID}}", "sample-order-1042"), status: apiPassed ? (s.api.method === "POST" ? 201 : 200) : 500, durationMs: 140 + index * 25, request: { headers: { Authorization: "[redacted]", "Content-Type": "application/json" }, body: s.api.body }, response: { headers: { "content-type": "application/json", "x-request-id": `sample-request-${index}` }, body: JSON.stringify(apiPassed ? { id: flowKey === "inventoryApi" ? "trail-daypack" : "sample-order-1042", status: flowKey === "inventoryApi" ? "in_stock" : "confirmed", quantity: flowKey === "inventoryApi" ? 42 : 1, total: 130.68, sample: true } : { error: "Synthetic sample upstream error", sample: true }), bodyTruncated: false }, assertions: [{ label: "Expected response status", passed: apiPassed }, { label: "$.id exists", passed: apiPassed }, { label: "Response matches JSON Schema", passed: apiPassed }] } : null;
        const screenshotPath = index === 5 && key === "visualApproved" ? ctx.artifacts?.visualApproved : index === 5 && key === "visualPending" ? ctx.artifacts?.visualPending : index === failAt && key === "checkoutFailed" ? ctx.artifacts?.mobile : null;
        await tx.stepResult.upsert({ where: { id: id(`step:${key}:${index}`) }, update: {}, create: { id: id(`step:${key}:${index}`), runId: entry.id, stepIndex: index, stepId: s.id, action: s.action, selector: s.selector, status: stepStatus, duration: stepStatus === "skipped" ? null : 160 + index * 90, errorMessage: stepStatus === "failed" ? `Sample failure: ${flowKey === "payment" ? "Expected cart items to remain after a declined payment" : "Expected the confirmation state to be visible"}` : null, apiResult: apiResult ? JSON.stringify(apiResult) : null, healedSelector: stepStatus === "healed" ? "[data-testid='save-notification-preferences']" : null, screenshotPath, diffPath: key === "visualPending" && index === 5 ? ctx.artifacts?.visualDiff : null, diffPercent: options.visual && index === 5 ? options.visual === "pending" ? (ctx.artifacts?.visualPercent ?? 4.8) : 0 : null, diffPixels: options.visual && index === 5 ? options.visual === "pending" ? (ctx.artifacts?.visualPixels ?? 44236) : 0 : null, visualStatus: options.visual && index === 5 ? options.visual : "not_required", visualReviewedAt: options.visual === "approved" ? finishedAt : null, visualReviewedById: options.visual === "approved" ? ctx.members.qa : null, createdAt } });
      }
      for (const testCase of definition.testCases) await tx.testCaseResult.upsert({ where: { id: id(`result:${key}:${testCase.id}`) }, update: {}, create: { id: id(`result:${key}:${testCase.id}`), testCaseId: testCase.id, runId: entry.id, workspaceId, userId: user.id, status: status === "passed" && !options.accessibility && !options.performance ? "passed" : "failed", definitionRevisionId: testCase.definitionRevisionId, definitionSnapshot: testCase.definitionSnapshot, notes: note, createdAt: finishedAt } });
      return entry;
    }
    const flowKeys = Object.keys(ctx.flows);
    for (let day = 30; day >= 1; day--) for (let slot = 0; slot < 6; slot++) {
      const flowKey = flowKeys[(day + slot) % flowKeys.length];
      const status = (day * 7 + slot) % 19 === 0 ? "error" : (day + slot * 3) % 9 === 0 ? "failed" : "passed";
      const profile = slot === 5 ? "android" : "default";
      await run(`history-${day}-${slot}`, flowKey, status, day - slot / 12, { browser: slot % 3 === 1 ? "firefox" : slot % 3 === 2 ? "webkit" : "chromium", profile, environment: day % 7 === 0 ? "production" : "staging", healed: flowKey === "profile" && day % 4 === 0 });
    }
    await run("loginPass", "login", "passed", 1.1);
    await run("checkoutPass", "checkout", "passed", 1.05);
    await run("apiPass", "ordersApi", "passed", 1);
    await run("checkoutFailed", "checkout", "failed", 0.9, { browser: "webkit", profile: "phone" });
    await run("checkoutVerified", "checkout", "passed", 0.4, { browser: "webkit", profile: "phone" });
    await run("paymentFailed", "payment", "failed", 0.8);
    await run("searchFlakyRoot", "search", "failed", 0.7);
    ctx.runs.searchFail = ctx.runs.searchFlakyRoot;
    await run("searchFlakyRetry", "search", "passed", 0.69, { retryOf: "searchFlakyRoot" });
    await run("visualApproved", "checkout", "passed", 0.6, { visual: "approved" });
    await run("visualPending", "checkout", "passed", 0.3, { visual: "pending" });
    await run("accessibilityFailed", "checkout", "passed", 0.2, { accessibility: true });
    await run("performanceFailed", "search", "passed", 0.1, { performance: true });
    await run("quarantined", "search", "passed", 0.15, { quarantined: true });
    if (ctx.artifacts) {
      for (const [name, runKey, path, category] of [
        ["baseline", "visualApproved", ctx.artifacts.visualApproved, "screenshot"],
        ["current", "visualPending", ctx.artifacts.visualPending, "screenshot"],
        ["diff", "visualPending", ctx.artifacts.visualDiff, "visual-diff"],
        ["mobile", "checkoutFailed", ctx.artifacts.mobile, "screenshot"],
      ]) {
        const bytes = await readStoredImage(path);
        await tx.artifact.upsert({ where: { provider_key: { provider: "local", key: path } }, update: {}, create: { id: id(`artifact:${name}`), workspaceId, runId: ctx.runs[runKey], provider: "local", key: path, category, mimeType: "image/png", byteSize: bytes.byteLength, checksum: createHash("sha256").update(bytes).digest("hex"), metadata: JSON.stringify({ sample: true, synthetic: true, note }), createdAt: now } });
      }
    }
    const qualitySamples = await seedQualitySamples(tx, ctx);
    const releaseSamples = await seedReleaseSamples(tx, ctx);
    const staleStep = await tx.testCaseStep.findFirstOrThrow({ where: { testCaseId: ctx.cases.stale.id, position: 1 } });
    await tx.testCaseStep.update({ where: { id: staleStep.id }, data: { instruction: "Verify the delivery promise now says 2–4 business days", expectedResult: "Product details and checkout both show the updated 2–4 day policy" } });
    await captureTestCaseRevision(tx, workspaceId, ctx.cases.stale.id, ctx.members.engineer);
    for (const [key, suite, interval] of [["nightly", "smoke", 1440], ["weekly", "regression", 10080], ["mobile", "mobile", 720]] as const) await tx.suiteSchedule.upsert({ where: { id: id(`schedule:${key}`) }, update: {}, create: { id: id(`schedule:${key}`), workspaceId, userId: user.id, suiteId: ctx.suites[suite], name: `Sample · ${key} checks (paused)`, active: false, targetUrl: baseUrl, environmentId: ctx.environments.staging, environment: "staging", intervalMinutes: interval, nextRunAt: new Date(now.getTime() + DAY), lastRunAt: ago(1) } });
    await tx.privateLocation.upsert({ where: { id: id("location") }, update: {}, create: { id: id("location"), workspaceId, userId: user.id, name: "Sample · Private QA network (offline)", active: false, status: "offline", enrollmentTokenHash: createHash("sha256").update(randomBytes(32)).digest("hex"), connectorName: "sample-connector", capabilities: JSON.stringify(["chromium", "firefox", "webkit"]), version: "sample", maxConcurrency: 3, lastSeenAt: ago(2) } });
    await tx.notificationPolicy.upsert({ where: { id: id("notification") }, update: {}, create: { id: id("notification"), workspaceId, name: "Sample · Critical failures (disabled)", enabled: false, eventNames: JSON.stringify(["run.completed"]), statuses: JSON.stringify(["failed", "error"]), environments: JSON.stringify(["staging", "production"]), minimumSeverity: "critical" } });
    const counts = { flows: await tx.flow.count({ where: { workspaceId, source: "demo", id: { in: Object.values(ctx.flows).map((f) => f.id) } } }), testCases: Object.keys(ctx.cases).length, suites: Object.keys(ctx.suites).length, runs: new Set(Object.values(ctx.runs)).size, releases: releaseSamples.counts.releases, plans: releaseSamples.counts.plans, requirements: releaseSamples.counts.requirements, failureClusters: qualitySamples.counts.clusters, defectLinks: qualitySamples.counts.links, deviceProfiles: Object.keys(ctx.profiles).length, sampleMembers: 3 };
    await tx.auditEvent.create({ data: { id: id("complete"), workspaceId, actorId: user.id, actorEmail: user.email, action: "sample-data.seeded", targetType: "workspace", targetId: workspaceId, metadata: JSON.stringify({ version: 1, counts, synthetic: true, networkActivity: false }) } });
    return { counts, synthetic: true, workspaceId, links: { dashboard: "/dashboard", releases: "/dashboard/releases", requirements: "/dashboard/requirements", quality: "/dashboard/quality", apiRun: `/dashboard/runs/${ctx.runs.apiPass}`, visualRun: `/dashboard/runs/${ctx.runs.visualPending}` } };
  }, { timeout: 120_000, maxWait: 10_000 });
  console.log(JSON.stringify({ workspace: membership.workspace.name, ...summary }, null, 2));
}

main().catch((error) => { console.error(error instanceof Error ? error.message : "Sample seed failed."); process.exitCode = 1; }).finally(() => prisma.$disconnect());
