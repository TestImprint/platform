import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import { randomBytes, createHash } from "crypto";

const prisma = new PrismaClient();

function daysAgo(n: number, hour = 9, minute = 0): Date {
  const d = new Date();
  d.setDate(d.getDate() - n);
  d.setHours(hour, minute, 0, 0);
  return d;
}

function minutesAgo(n: number): Date {
  return new Date(Date.now() - n * 60 * 1000);
}

function minutesFromNow(n: number): Date {
  return new Date(Date.now() + n * 60 * 1000);
}

async function main() {
  console.log("Seeding database…");

  const password = await bcrypt.hash("password123", 10);

  const user = await prisma.user.create({
    data: {
      email: "demo@testimprint.example",
      password,
      workspace: "demo",
      name: "Demo User",
    },
  });

  console.log(`Created user demo@testimprint.example (id=${user.id})`);

  /* ── Flows ─────────────────────────────────────────────────────────────── */
  const loginSteps = [
    { id: "s1", action: "navigate", selector: "body", value: "https://app.example.com/login", tag_name: "body", text_content: "", timestamp: Date.now(), url: "https://app.example.com/login", source: "extension" },
    { id: "s2", action: "click", selector: "input#email", tag_name: "input", text_content: "", timestamp: Date.now(), url: "https://app.example.com/login", source: "extension" },
    { id: "s3", action: "input", selector: "input#email", value: "user@example.com", tag_name: "input", timestamp: Date.now(), url: "https://app.example.com/login", source: "extension" },
    { id: "s4", action: "input", selector: "input#password", value: "••••••", tag_name: "input", timestamp: Date.now(), url: "https://app.example.com/login", source: "extension" },
    { id: "s5", action: "click", selector: "button[type='submit']", tag_name: "button", text_content: "Sign in", timestamp: Date.now(), url: "https://app.example.com/login", source: "extension" },
  ];

  const checkoutSteps = [
    { id: "c1", action: "navigate", selector: "body", value: "https://shop.example.com", tag_name: "body", timestamp: Date.now(), url: "https://shop.example.com", source: "extension" },
    { id: "c2", action: "click", selector: "[data-testid='product-card-1']", tag_name: "div", text_content: "Wireless headphones", timestamp: Date.now(), url: "https://shop.example.com", source: "extension" },
    { id: "c3", action: "click", selector: "button[data-action='add-to-cart']", tag_name: "button", text_content: "Add to cart", timestamp: Date.now(), url: "https://shop.example.com/p/1", source: "extension" },
    { id: "c4", action: "click", selector: "a[href='/cart']", tag_name: "a", text_content: "Cart", timestamp: Date.now(), url: "https://shop.example.com/p/1", source: "extension" },
    { id: "c5", action: "click", selector: "button#checkout", tag_name: "button", text_content: "Checkout", timestamp: Date.now(), url: "https://shop.example.com/cart", source: "extension" },
    { id: "c6", action: "input", selector: "input[name='cardNumber']", value: "4242 4242 4242 4242", tag_name: "input", timestamp: Date.now(), url: "https://shop.example.com/checkout", source: "extension" },
    { id: "c7", action: "input", selector: "input[name='cvv']", value: "123", tag_name: "input", timestamp: Date.now(), url: "https://shop.example.com/checkout", source: "extension" },
    { id: "c8", action: "click", selector: "button[type='submit']", tag_name: "button", text_content: "Place order", timestamp: Date.now(), url: "https://shop.example.com/checkout", source: "extension" },
  ];

  const searchSteps = [
    { id: "se1", action: "navigate", selector: "body", value: "https://shop.example.com", tag_name: "body", timestamp: Date.now(), url: "https://shop.example.com", source: "cloud" },
    { id: "se2", action: "click", selector: "input#search", tag_name: "input", timestamp: Date.now(), url: "https://shop.example.com", source: "cloud" },
    { id: "se3", action: "input", selector: "input#search", value: "headphones", tag_name: "input", timestamp: Date.now(), url: "https://shop.example.com", source: "cloud" },
    { id: "se4", action: "keypress", selector: "input#search", value: "Enter", tag_name: "input", timestamp: Date.now(), url: "https://shop.example.com", source: "cloud" },
    { id: "se5", action: "click", selector: "button[data-filter='wireless']", tag_name: "button", text_content: "Wireless", timestamp: Date.now(), url: "https://shop.example.com/search", source: "cloud" },
    { id: "se6", action: "click", selector: ".product-card:nth-child(1)", tag_name: "div", timestamp: Date.now(), url: "https://shop.example.com/search", source: "cloud" },
  ];

  const signupSteps = [
    { id: "su1", action: "navigate", selector: "body", value: "https://app.example.com/signup", tag_name: "body", timestamp: Date.now(), url: "https://app.example.com/signup", source: "web" },
    { id: "su2", action: "input", selector: "input[name='name']", value: "Test User", tag_name: "input", timestamp: Date.now(), url: "https://app.example.com/signup", source: "web" },
    { id: "su3", action: "input", selector: "input[name='email']", value: "test@example.com", tag_name: "input", timestamp: Date.now(), url: "https://app.example.com/signup", source: "web" },
    { id: "su4", action: "input", selector: "input[name='password']", value: "••••••", tag_name: "input", timestamp: Date.now(), url: "https://app.example.com/signup", source: "web" },
    { id: "su5", action: "click", selector: "input[name='terms']", tag_name: "input", text_content: "checked", timestamp: Date.now(), url: "https://app.example.com/signup", source: "web" },
    { id: "su6", action: "click", selector: "button[type='submit']", tag_name: "button", text_content: "Create account", timestamp: Date.now(), url: "https://app.example.com/signup", source: "web" },
    { id: "su7", action: "navigate", selector: "body", value: "https://app.example.com/welcome", tag_name: "body", timestamp: Date.now(), url: "https://app.example.com/welcome", source: "web" },
  ];

  const loginFlow = await prisma.flow.create({
    data: { name: "Login flow", source: "extension", steps: JSON.stringify(loginSteps), stepCount: loginSteps.length, userId: user.id },
  });
  const checkoutFlow = await prisma.flow.create({
    data: { name: "Checkout happy path", source: "extension", steps: JSON.stringify(checkoutSteps), stepCount: checkoutSteps.length, userId: user.id },
  });
  const searchFlow = await prisma.flow.create({
    data: { name: "Search and filter products", source: "cloud", steps: JSON.stringify(searchSteps), stepCount: searchSteps.length, userId: user.id },
  });
  const signupFlow = await prisma.flow.create({
    data: { name: "Sign up new user", source: "web", steps: JSON.stringify(signupSteps), stepCount: signupSteps.length, userId: user.id },
  });

  console.log("Created 4 flows");

  /* ── Private Location ──────────────────────────────────────────────────── */
  const enrollmentToken = `qvloc_enroll_${randomBytes(24).toString("hex")}`;
  const connectorToken = `qvloc_conn_${randomBytes(24).toString("hex")}`;

  const officeLocation = await prisma.privateLocation.create({
    data: {
      name: "Office Network",
      enrollmentTokenHash: createHash("sha256").update(enrollmentToken).digest("hex"),
      connectorTokenHash: createHash("sha256").update(connectorToken).digest("hex"),
      connectorName: "office-laptop",
      lastSeenAt: minutesAgo(2),
      status: "online",
      active: true,
      userId: user.id,
    },
  });

  console.log("Created 1 private location");

  /* ── Suite ─────────────────────────────────────────────────────────────── */
  const smokeSuite = await prisma.suite.create({
    data: {
      name: "Smoke Tests",
      description: "Critical paths that must work before every release.",
      userId: user.id,
    },
  });

  await prisma.suiteFlow.createMany({
    data: [
      { suiteId: smokeSuite.id, flowId: loginFlow.id, position: 0 },
      { suiteId: smokeSuite.id, flowId: checkoutFlow.id, position: 1 },
      { suiteId: smokeSuite.id, flowId: searchFlow.id, position: 2 },
    ],
  });

  console.log("Created 1 suite with 3 flows");

  /* ── Suite Schedule ────────────────────────────────────────────────────── */
  await prisma.suiteSchedule.create({
    data: {
      name: "Nightly smoke run",
      active: true,
      targetUrl: "https://staging.example.com",
      environment: "staging",
      browser: "chromium",
      intervalMinutes: 1440, // daily
      nextRunAt: minutesFromNow(60 * 8),
      lastRunAt: daysAgo(1, 2, 0),
      suiteId: smokeSuite.id,
      userId: user.id,
    },
  });

  await prisma.suiteSchedule.create({
    data: {
      name: "Hourly health check",
      active: true,
      targetUrl: "https://app.example.com",
      environment: "production",
      browser: "chromium",
      intervalMinutes: 60,
      nextRunAt: minutesFromNow(15),
      lastRunAt: minutesAgo(45),
      privateLocationId: officeLocation.id,
      suiteId: smokeSuite.id,
      userId: user.id,
    },
  });

  await prisma.suiteSchedule.create({
    data: {
      name: "Weekly checkout regression",
      active: false,
      targetUrl: "https://staging.example.com/checkout",
      environment: "staging",
      browser: "firefox",
      intervalMinutes: 60 * 24 * 7,
      nextRunAt: minutesFromNow(60 * 24 * 3),
      suiteId: smokeSuite.id,
      userId: user.id,
    },
  });

  console.log("Created 3 schedules");

  /* ── Runs ──────────────────────────────────────────────────────────────── */
  const flows = [loginFlow, checkoutFlow, searchFlow, signupFlow];
  const targetUrls = [
    "https://staging.example.com",
    "https://app.example.com",
    "https://shop.example.com",
  ];

  // 14 days of runs, varying status
  const runPlan: Array<{
    flow: typeof loginFlow;
    daysAgo: number;
    hour: number;
    status: "passed" | "failed" | "error" | "running" | "pending";
    duration: number | null;
    triggerSource: "manual" | "schedule";
    executionMode: "cloud" | "private";
  }> = [
    { flow: loginFlow, daysAgo: 13, hour: 9, status: "passed", duration: 4200, triggerSource: "schedule", executionMode: "cloud" },
    { flow: checkoutFlow, daysAgo: 13, hour: 9, status: "passed", duration: 12800, triggerSource: "schedule", executionMode: "cloud" },
    { flow: searchFlow, daysAgo: 12, hour: 14, status: "failed", duration: 8400, triggerSource: "manual", executionMode: "cloud" },
    { flow: loginFlow, daysAgo: 11, hour: 9, status: "passed", duration: 4100, triggerSource: "schedule", executionMode: "cloud" },
    { flow: checkoutFlow, daysAgo: 11, hour: 9, status: "passed", duration: 13200, triggerSource: "schedule", executionMode: "cloud" },
    { flow: searchFlow, daysAgo: 10, hour: 9, status: "passed", duration: 6700, triggerSource: "schedule", executionMode: "cloud" },
    { flow: signupFlow, daysAgo: 9, hour: 11, status: "failed", duration: 5500, triggerSource: "manual", executionMode: "cloud" },
    { flow: loginFlow, daysAgo: 8, hour: 9, status: "passed", duration: 3900, triggerSource: "schedule", executionMode: "cloud" },
    { flow: checkoutFlow, daysAgo: 7, hour: 9, status: "passed", duration: 12500, triggerSource: "schedule", executionMode: "cloud" },
    { flow: searchFlow, daysAgo: 7, hour: 9, status: "passed", duration: 6200, triggerSource: "schedule", executionMode: "cloud" },
    { flow: loginFlow, daysAgo: 5, hour: 14, status: "passed", duration: 4500, triggerSource: "manual", executionMode: "private" },
    { flow: checkoutFlow, daysAgo: 4, hour: 9, status: "error", duration: 1200, triggerSource: "schedule", executionMode: "cloud" },
    { flow: loginFlow, daysAgo: 3, hour: 9, status: "passed", duration: 4300, triggerSource: "schedule", executionMode: "cloud" },
    { flow: checkoutFlow, daysAgo: 3, hour: 9, status: "passed", duration: 13800, triggerSource: "schedule", executionMode: "cloud" },
    { flow: searchFlow, daysAgo: 2, hour: 9, status: "failed", duration: 9100, triggerSource: "schedule", executionMode: "cloud" },
    { flow: signupFlow, daysAgo: 2, hour: 16, status: "passed", duration: 7800, triggerSource: "manual", executionMode: "cloud" },
    { flow: loginFlow, daysAgo: 1, hour: 9, status: "passed", duration: 4100, triggerSource: "schedule", executionMode: "cloud" },
    { flow: checkoutFlow, daysAgo: 1, hour: 9, status: "passed", duration: 13100, triggerSource: "schedule", executionMode: "cloud" },
    { flow: searchFlow, daysAgo: 0, hour: 9, status: "passed", duration: 6500, triggerSource: "schedule", executionMode: "cloud" },
  ];

  const createdRuns: { id: string; flow: typeof loginFlow; status: string }[] = [];

  for (const r of runPlan) {
    const created = new Date(daysAgo(r.daysAgo, r.hour));
    const finished = r.duration ? new Date(created.getTime() + r.duration) : null;
    const targetUrl = targetUrls[Math.floor(Math.random() * targetUrls.length)];

    const run = await prisma.run.create({
      data: {
        flowId: r.flow.id,
        userId: user.id,
        suiteId: smokeSuite.id,
        targetUrl,
        environment: r.daysAgo % 3 === 0 ? "production" : "staging",
        browser: "chromium",
        triggerSource: r.triggerSource,
        executionMode: r.executionMode,
        privateLocationId: r.executionMode === "private" ? officeLocation.id : null,
        status: r.status,
        duration: r.duration,
        createdAt: created,
        finishedAt: finished,
      },
    });
    createdRuns.push({ id: run.id, flow: r.flow, status: r.status });

    // Step results for this run
    const steps = JSON.parse(r.flow.steps) as Array<{ id: string; action: string; selector: string }>;
    const failAt = r.status === "failed" || r.status === "error" ? Math.max(1, Math.floor(steps.length / 2)) : -1;

    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      let stepStatus: string = "passed";
      let errorMessage: string | null = null;
      if (failAt === i) {
        stepStatus = r.status === "error" ? "error" : "failed";
        errorMessage = `Timeout 5000ms exceeded waiting for selector "${step.selector}"`;
      } else if (failAt !== -1 && i > failAt) {
        stepStatus = "skipped";
      }

      await prisma.stepResult.create({
        data: {
          runId: run.id,
          stepIndex: i,
          stepId: step.id,
          action: step.action,
          selector: step.selector,
          status: stepStatus,
          errorMessage,
          duration: stepStatus === "passed" ? 200 + Math.floor(Math.random() * 800) : stepStatus === "skipped" ? null : 5000,
        },
      });
    }
  }

  // 1 currently running
  const runningRun = await prisma.run.create({
    data: {
      flowId: loginFlow.id,
      userId: user.id,
      targetUrl: "https://staging.example.com",
      environment: "staging",
      browser: "chromium",
      triggerSource: "manual",
      executionMode: "cloud",
      status: "running",
      createdAt: minutesAgo(1),
    },
  });
  await prisma.stepResult.create({
    data: { runId: runningRun.id, stepIndex: 0, stepId: "s1", action: "navigate", selector: "body", status: "passed", duration: 320 },
  });
  await prisma.stepResult.create({
    data: { runId: runningRun.id, stepIndex: 1, stepId: "s2", action: "click", selector: "input#email", status: "pending" },
  });

  console.log(`Created ${runPlan.length + 1} runs with step results`);

  /* ── Heal Suggestions ──────────────────────────────────────────────────── */
  const failedRuns = createdRuns.filter((r) => r.status === "failed");
  for (const failed of failedRuns.slice(0, 2)) {
    const steps = JSON.parse(failed.flow.steps) as Array<{ id: string; action: string; selector: string }>;
    const failedStepIndex = Math.max(1, Math.floor(steps.length / 2));
    const failedStep = steps[failedStepIndex];
    await prisma.healSuggestion.create({
      data: {
        runId: failed.id,
        flowId: failed.flow.id,
        stepIndex: failedStepIndex,
        stepId: failedStep.id,
        originalSelector: failedStep.selector,
        suggestedSelector: failedStep.selector.includes("#")
          ? failedStep.selector.replace("#", "[data-testid='") + "']"
          : `${failedStep.selector}.updated`,
        confidence: 0.92,
        reasoning: `The original selector did not match any element. We found a similar element using a more stable data-testid attribute, which should be more resilient to UI refactors.`,
        status: "pending",
        userId: user.id,
      },
    });
  }

  // 1 approved heal
  const oldFailed = createdRuns.filter((r) => r.status === "failed")[0];
  if (oldFailed) {
    await prisma.healSuggestion.create({
      data: {
        runId: oldFailed.id,
        flowId: oldFailed.flow.id,
        stepIndex: 1,
        stepId: "s2",
        originalSelector: ".old-class-name",
        suggestedSelector: "[data-testid='login-button']",
        confidence: 0.96,
        reasoning: "Selector matched a deprecated CSS class. The new selector uses a stable test id.",
        status: "approved",
        reviewedAt: daysAgo(2),
        userId: user.id,
      },
    });
  }

  console.log(`Created heal suggestions`);

  /* ── Test Cases ────────────────────────────────────────────────────────── */
  const tc1 = await prisma.testCase.create({
    data: {
      title: "User can log in with valid credentials",
      description: "Verify the happy path login flow works end-to-end.",
      status: "active",
      priority: "critical",
      tags: JSON.stringify(["smoke", "auth"]),
      flowId: loginFlow.id,
      userId: user.id,
    },
  });
  await prisma.testCaseStep.createMany({
    data: [
      { testCaseId: tc1.id, position: 0, instruction: "Navigate to /login", expectedResult: "Login form is visible" },
      { testCaseId: tc1.id, position: 1, instruction: "Enter valid email and password", expectedResult: "Form is filled correctly" },
      { testCaseId: tc1.id, position: 2, instruction: "Click Sign In button", expectedResult: "User is redirected to /dashboard" },
    ],
  });

  const tc2 = await prisma.testCase.create({
    data: {
      title: "Cart total is calculated correctly",
      description: "Verify the displayed total matches the sum of item prices plus tax.",
      status: "active",
      priority: "high",
      tags: JSON.stringify(["checkout", "regression"]),
      flowId: checkoutFlow.id,
      userId: user.id,
    },
  });
  await prisma.testCaseStep.createMany({
    data: [
      { testCaseId: tc2.id, position: 0, instruction: "Add 2 items to cart", expectedResult: "Cart shows 2 items" },
      { testCaseId: tc2.id, position: 1, instruction: "Open cart page", expectedResult: "Total reflects item prices" },
      { testCaseId: tc2.id, position: 2, instruction: "Verify tax is applied", expectedResult: "Total = subtotal + tax" },
    ],
  });

  const tc3 = await prisma.testCase.create({
    data: {
      title: "Admin can delete a user account",
      description: "Manual workflow - sensitive action.",
      status: "draft",
      priority: "medium",
      tags: JSON.stringify(["admin", "manual"]),
      userId: user.id,
    },
  });
  await prisma.testCaseStep.createMany({
    data: [
      { testCaseId: tc3.id, position: 0, instruction: "Sign in as admin", expectedResult: "Admin dashboard visible" },
      { testCaseId: tc3.id, position: 1, instruction: "Find user in user list", expectedResult: "User row is shown" },
      { testCaseId: tc3.id, position: 2, instruction: "Click Delete; confirm in modal", expectedResult: "User removed from list" },
    ],
  });

  // Test case results
  await prisma.testCaseResult.create({
    data: { testCaseId: tc1.id, runId: createdRuns[createdRuns.length - 3]?.id, status: "passed", userId: user.id, createdAt: daysAgo(1) },
  });
  await prisma.testCaseResult.create({
    data: { testCaseId: tc1.id, status: "passed", notes: "Manually verified after deploy", userId: user.id, createdAt: daysAgo(3) },
  });
  await prisma.testCaseResult.create({
    data: { testCaseId: tc2.id, status: "failed", notes: "Tax calculation off by 0.01 on EU orders", userId: user.id, createdAt: daysAgo(2) },
  });

  console.log("Created 3 test cases with steps and results");

  console.log("\n✓ Seed complete");
  console.log("  Login: demo@testimprint.example / password123");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
