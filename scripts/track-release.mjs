import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fingerprint } from "./qualification-identity.mjs";
import { cycle } from "./qualification-cycle.mjs";
import { releaseName, plans, qualificationSteps } from "./qualification-plan.mjs";

import { api, origin, workspace } from "./local-qualification.mjs";
const identity = await fingerprint();
const candidate = cycle(identity);
const name = candidate.projectName;
const project = (await api("projects")).projects.find(item => item.name === name)
  ?? (await api("projects", { name, description: "Self-hosted release verification and pilot sign-off." })).project;
const projectId = project.id;
const releases = await api("releases?projectId=" + projectId);
const matches = releases.filter(item => item.name === releaseName);
if (matches.length > 1) throw new Error("Multiple qualification releases in the same project.");
const release = matches[0]
  ?? await api("releases", { name: releaseName, projectId, status: "active", description: candidate.description });
candidate.check(release);
const releaseId = release.id;
const cases = await api(`test-cases?projectId=${projectId}&limit=100`);
const requirements = await api("requirements?releaseId=" + releaseId);
const existingPlans = await api("test-plans?releaseId=" + releaseId);
for (const [planName, checks] of plans) {
  const matchingPlans = existingPlans.filter(item => item.name === planName);
  const current = matchingPlans[0];
  if (matchingPlans.length > 1 || (current && current.status !== "active")) {
    throw new Error("Expected a single active plan for " + planName + ".");
  }
  const testCaseIds = [];
  for (const [code, title, instruction, expectedResult] of checks) {
    const key = "TI1-" + code + "-" + candidate.suffix;
    const requirement = requirements.find(item => item.key === key) ?? await api("requirements", {
      projectId, releaseId, title, key, status: "active", description: expectedResult,
    });
    const caseTitle = "TI1-" + code + " · " + title;
    const item = cases.find(row => row.title === caseTitle) ?? await api("test-cases", {
      projectId, workspaceId: workspace, title: caseTitle, priority: "critical", status: "active",
      tags: ["release-1.0", planName], preConditions: "Use a named release candidate and a separate test environment.",
      steps: qualificationSteps(instruction, expectedResult),
    });
    if (!requirement.cases.some(link => link.testCaseId === item.id)) {
      await api("requirements/" + requirement.id + "/cases", { testCaseIds: [item.id] });
    }
    testCaseIds.push(item.id);
  }
  if (!current) await api("test-plans", { name: planName, releaseId, testCaseIds, status: "active" });
  else {
    const detail = await api("test-plans/" + current.id);
    const missing = testCaseIds.filter(id => !detail.cases.some(row => row.testCaseId === id));
    if (missing.length) await api("test-plans/" + current.id + "/cases", { testCaseIds: missing });
  }
}
const detail = await api("releases/" + releaseId);
candidate.check(detail);
if (identity !== await fingerprint()) throw new Error("The candidate changed while preparing its plans.");
const report = JSON.stringify({ identity, workspaceId: workspace, url: origin + "/dashboard/releases/" + releaseId, projectId, plans: detail.plans.map(plan => plan.name), readiness: detail.readiness }, null, 2);
await mkdir(dirname(candidate.tracker), { recursive: true });
await writeFile(candidate.tracker, report + "\n", { mode: 0o600 });
console.log(report);
