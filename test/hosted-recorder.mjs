import assert from "node:assert/strict";
import { withHostedAuth } from "./fixtures/hosted-auth-fixture.mjs";

await withHostedAuth("production", async ({ prisma }) => {
  const origin = "https://app.example.test";
  process.env.PUBLIC_APP_URL = origin;
  const { app } = await import("../src/server/app.ts");
  const { createSessionToken } = await import("../src/server/auth.ts");
  const { clearExpiredDesktopHandoffs } = await import("../src/server/desktop-auth.ts");
  const user = await prisma.user.create({ data: {
    email: "recorder@example.test", emailVerified: new Date(), password: "", workspace: "Primary",
  } });
  const userId = user.id;
  async function createWorkspace(name) {
    const workspace = await prisma.workspace.create({ data: { ownerId: userId, name, slug: name } });
    const workspaceId = workspace.id;
    const member = await prisma.workspaceMember.create({ data: { userId, workspaceId, role: "owner" } });
    const project = await prisma.project.create({ data: { name, nameKey: name, workspaceId } });
    const suite = await prisma.suite.create({ data: { name, projectId: project.id, userId, workspaceId } });
    return { workspaceId, suite, project, member };
  }
  const { workspaceId, suite, project, member } = await createWorkspace("primary");
  const other = await createWorkspace("secondary");
  const headers = { Origin: origin, Cookie: "session=" + await createSessionToken(userId, workspaceId), "X-Workspace": workspaceId, "X-Recorder-User": userId };
  const step = { id: "one", action: "navigate", source: "web", selector: "", tag_name: "",
    url: "https://shop.example.test/", value: "https://shop.example.test/", timestamp: Date.now() };
  const flow = { name: "Check out", suiteId: suite.id, source: "web", steps: [step] };
  const extension = { name: "Browser", source: "extension", projectId: project.id, steps: [{ ...step, source: "extension" }] };
  const extHeaders = { ...headers };
  const request = async (path, status, auth, body) => {
    const response = await app.request("/api/" + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { "Content-Type": "application/json", ...auth }, body: JSON.stringify(body),
    });
    assert.equal(response.status, status, path + " returned " + response.status + ", expected " + status);
    assert.match(response.headers.get("cache-control"), /no-store/);
    assert.equal(response.headers.get("set-cookie"), null);
    return response.json();
  };
  const launch = async () => {
    const { code, expiresIn } = await request("auth/desktop-handoff", 200, headers, { suiteId: suite.id });
    assert.equal(expiresIn, 60);
    return code;
  };
  const exchange = (code, status = 200, recorderVersion = "1.0.0") => request("auth/desktop-exchange", status, {}, { code, recorderVersion });

  await request("auth/desktop-handoff", 401, {}, { suiteId: suite.id });
  await request("auth/desktop-handoff", 409, { ...headers, "X-Recorder-User": "stale" }, { suiteId: suite.id });
  await request("auth/desktop-handoff", 403, { ...headers, Origin: "https://untrusted.example" }, { suiteId: suite.id });
  await request("auth/desktop-handoff", 409, { ...headers, "X-Workspace": other.workspaceId }, { suiteId: suite.id });
  await request("auth/desktop-handoff", 400, headers, {});
  await request("auth/desktop-handoff", 404, headers, { suiteId: other.suite.id });
  const expired = await launch();
  clearExpiredDesktopHandoffs(Date.now() + 61_000);
  await exchange(expired, 401);
  // Keep the published preview working during the transition to the 1.0 recorder.
  assert.equal((await exchange(await launch(), 200, "0.1.1")).expiresIn, 900);
  await exchange(await launch(), 426, "0.1.0");
  const outdated = await launch();
  await request("auth/desktop-exchange", 426, {}, { code: outdated });
  await exchange(outdated, 401);
  const code = await launch();
  const { token, expiresIn } = await exchange(code);
  assert.equal(expiresIn, 900);
  await exchange(code, 401);
  await exchange(token, 400);
  const desktop = { Authorization: "Bearer " + token };
  await request("auth/me", 401, desktop);
  await request("auth/me", 401, { Cookie: "session=" + token });
  await request("flows", 401, desktop);
  await request("auth/desktop-handoff", 401, desktop, { suiteId: suite.id });
  await request("flows", 401, { Cookie: "session=" + token }, flow);
  await request("flows", 403, desktop, { ...flow, suiteId: other.suite.id });
  await request("flows", 403, desktop, { ...flow, suiteId: null });
  await request("flows", 403, desktop, { ...flow, projectId: other.project.id });
  await request("flows", 403, desktop, { ...flow, recordingSessionId: "invalid" });
  await request("flows", 403, desktop, { ...flow, source: "native" });
  for (const action of ["launch", "native_click", "terminal_open", "js", "api", "advanced"]) {
    await request("flows", 400, desktop, { ...flow, steps: [step, { ...step, id: "two", action }] });
  }
  await request("flows", 400, desktop, { ...flow, steps: [] });
  await request("flows", 403, { ...extHeaders, Origin: "chrome-extension://untrusted" }, extension);
  await request("flows", 409, { ...extHeaders, "X-Recorder-User": "changed" }, extension);
  await request("flows", 409, { ...extHeaders, "X-Workspace": other.workspaceId }, extension);
  await request("flows", 404, extHeaders, { ...extension, projectId: other.project.id });
  assert.equal(await prisma.flow.count(), 0);
  const saved = await request("flows", 201, desktop, { ...flow, steps: [
    { ...step, screenshot: "private-thumbnail" },
    { ...step, id: "two", action: "capture", capture_name: "total", selector: "#total", value: "private-value", text_content: "private-text" },
  ] });
  assert.doesNotMatch((await prisma.flow.findUniqueOrThrow({ where: { id: saved.id } })).steps, /private-/);
  assert.equal(saved.projectId, project.id);
  assert.equal(await prisma.suiteFlow.count({ where: { suiteId: suite.id, flowId: saved.id } }), 1);
  const browser = await request("flows", 201, extHeaders, extension);
  assert.equal(browser.projectId, project.id);
  assert.equal(await prisma.flow.count({ where: { workspaceId, userId } }), 2);

  const revoked = await launch();
  const update = role => prisma.workspaceMember.update({ where: { id: member.id }, data: { role } });
  await update("viewer");
  await exchange(revoked, 403);
  await request("flows", 403, desktop, flow);
  await request("flows", 403, extHeaders, extension);
  await request("auth/desktop-handoff", 403, headers, { suiteId: suite.id });
  await update("owner");
  const invalidated = await launch();
  await prisma.user.update({ where: { id: userId }, data: { sessionVersion: { increment: 1 } } });
  await exchange(invalidated, 403);
  await request("flows", 403, desktop, flow);
  headers.Cookie = "session=" + await createSessionToken(userId, workspaceId);
  const current = await exchange(await launch());
  const currentAuth = { Authorization: "Bearer " + current.token };
  await prisma.workspaceMember.delete({ where: { id: member.id } });
  await request("flows", 403, currentAuth, flow);
  clearExpiredDesktopHandoffs(Date.now() + 901_000);
  await request("flows", 401, currentAuth, flow);
  assert.equal(await prisma.flow.count(), 2);
  console.log("Cloud recorder saves, origin checks, suite and project binding, expiry and revocation passed.");
});
