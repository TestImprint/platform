import { join } from "node:path";
import { expect } from "playwright/test";

export async function checkWorkspaceInvitations({ browser, owner, origin, workspace, prisma, output, errors }) {
  const password = "disposable-workflow-fixture";
  const existingEmail = "returning@example.test";
  const separateEmail = "separate-signup@example.test";
  const me = page => page.evaluate(async () => (await fetch("/api/auth/me")).json());
  const link = (page, name) => page.getByRole("link", { name, exact: true });
  const button = (page, name) => page.getByRole("button", { name, exact: true });
  async function capture(page, name, mask = []) {
    if (!output) return;
    await page.screenshot({ path: join(output, name + ".png"), animations: "disabled", mask, maskColor: "#28384d" });
  }
  async function asGuest(visit) {
    const guest = await browser.newContext({ viewport: { width: 1440, height: 960 } });
    try {
      const page = await guest.newPage();
      page.on("pageerror", error => errors.push(error.message));
      await visit(page);
    } finally {
      await guest.close();
    }
  }
  async function submit(page, name) {
    await page.getByLabel("Password", { exact: true }).fill(password);
    await button(page, name).click();
    await expect(page).toHaveURL(origin + "/dashboard");
    const dashboardControl = page.viewportSize().width < 768 ? button(page, "Open navigation") : link(page, "TestImprint");
    await expect(dashboardControl).toBeVisible();
    return me(page);
  }

  // Create an existing user through normal signup without entering a workspace name.
  await asGuest(async page => {
    await page.goto(origin + "/signup?invite=");
    await expect(page.getByRole("heading", { name: "Invitation unavailable" })).toBeVisible();
    await expect(page.locator("form")).toHaveCount(0);
    await page.goto(origin + "/signup");
    await page.getByLabel("Work email", { exact: true }).fill(existingEmail);
    const user = await submit(page, /^create account$/i);
    expect(user).toMatchObject({ email: existingEmail, activeWorkspace: { role: "owner" } });
    expect(user.activeWorkspace.id).not.toBe(workspace.id);
  });

  const workspaceCount = await prisma.workspace.count();
  for (const email of ["reviewer@example.test", existingEmail, separateEmail]) {
    const existing = email === existingEmail;
    await owner.goto(origin + "/dashboard/settings?tab=team");
    await owner.getByLabel("Invite email").fill(email);
    await owner.getByLabel("Invitation role").selectOption("viewer");
    await button(owner, "Create invite link").click();
    const input = owner.getByLabel("Invitation link", { exact: true });
    await expect(input).toHaveJSProperty("readOnly", true);
    await expect(button(owner, "Copy link")).toBeEnabled();
    const invite = new URL(await input.inputValue());
    expect(invite.origin).toBe(origin);
    expect(invite.pathname).toMatch(/^\/invite\/qvinv_[\w-]+$/);
    const token = invite.pathname.split("/").at(-1);
    if (!existing && email !== separateEmail) await capture(owner, "workspace-invite-link", [input]);

    await asGuest(async page => {
      if (email === separateEmail) {
        await page.goto(origin + "/signup");
        await page.getByLabel("Work email", { exact: true }).fill(email);
        const user = await submit(page, /^create account$/i);
        expect(user.activeWorkspace.id).not.toBe(workspace.id);
        const banner = page.getByRole("heading", { name: "You have a pending workspace invitation" });
        await expect(banner).toBeVisible();
        await page.goto(invite.href);
        await button(page, "Join " + workspace.name).click();
        await expect(page).toHaveURL(origin + "/dashboard");
        await expect(button(page, "Record a test")).toBeDisabled();
        await expect(banner).toHaveCount(0);
        expect(await me(page)).toMatchObject({ email, activeWorkspace: { id: workspace.id, role: "viewer" } });
        return;
      }
      if (existing) {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto(origin + "/signin");
        await page.getByLabel("Work email", { exact: true }).fill("reviewer@example.test");
        await submit(page, "Sign In");
        await page.goto(invite.href);
        await button(page, "Sign out and switch accounts").click();
        await expect(page).toHaveURL(origin + "/signin?invite=" + token);
        expect(await page.evaluate(async () => (await fetch("/api/auth/me")).status)).toBe(401);
      }
      await page.goto(invite.href);
      const signup = "/signup?invite=" + token;
      const signin = "/signin?invite=" + token;
      await expect(link(page, "Create account")).toHaveAttribute("href", signup);
      await expect(link(page, "Sign in")).toHaveAttribute("href", signin);
      await expect(page.getByText(workspace.name).first()).toBeVisible();
      if (!existing) await capture(page, "workspace-invitation");
      await link(page, existing ? "Sign in" : "Create account").click();
      if (!existing) {
        // Switching between forms must preserve the invitation across document loads.
        await expect(page).toHaveURL(origin + signup);
        await link(page, "Sign in").click();
        await expect(page).toHaveURL(origin + signin);
        await link(page, "Sign up").click();
      }
      await expect(page).toHaveURL(origin + (existing ? signin : signup));
      const address = page.getByLabel("Work email", { exact: true });
      await expect(address).toHaveValue(email);
      await expect(address).toHaveJSProperty("readOnly", true);
      await expect(page.getByText(workspace.name).first()).toBeVisible();
      await expect(page.getByRole("textbox", { name: /workspace/i })).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      if (output) await expect(page.locator("form")).toHaveCSS("opacity", "1");
      await capture(page, existing ? "workspace-invite-signin" : "workspace-invite-signup");
      const user = await submit(page, existing ? "Sign in and join" : "Create account and join");
      expect(user).toMatchObject({ email, activeWorkspace: { id: workspace.id, role: "viewer" } });
    });
    await asGuest(async page => {
      await page.goto(origin + "/signup?invite=" + token);
      await expect(page.getByRole("heading", { name: "Invitation unavailable" })).toBeVisible();
      await expect(page.locator("form")).toHaveCount(0);
    });
    expect(await prisma.workspace.count()).toBe(workspaceCount + (email === separateEmail ? 1 : 0));
    expect(await me(owner)).toMatchObject({ id: workspace.ownerId, activeWorkspace: { id: workspace.id, role: "owner" } });
  }
  // A returning owner should be able to retrieve an existing link without rotating it.
  const email = "invitation-controls@example.test";
  await owner.goto(origin + "/dashboard/settings?tab=team");
  await owner.getByLabel("Invite email").fill(email);
  await owner.getByLabel("Invitation role").selectOption("admin");
  await button(owner, "Create invite link").click();
  const input = owner.getByLabel("Invitation link", { exact: true });
  const row = owner.getByRole("group", { name: "Invitation for " + email, exact: true });
  const rowInput = row.getByLabel("Invitation link", { exact: true });
  const token = url => new URL(url).pathname.split("/").at(-1);
  const preview = url => owner.request.get(origin + "/api/workspaces/invitations/" + token(url));
  const original = await input.inputValue();
  await owner.reload();
  await expect(button(row, "View link")).toBeVisible();
  await expect(input).toHaveCount(0);
  const endpoint = "**/api/workspaces/*/invitations/*/link";
  await owner.route(endpoint, route => route.fulfill({ status: 503, json: { error: "Could not fetch invitation." } }));
  await button(row, "View link").click();
  await expect(row.getByRole("alert")).toHaveText("Could not fetch invitation.");
  await owner.unroute(endpoint);
  await button(row, "View link").click();
  await expect(rowInput).toHaveValue(original);
  await expect(row.getByRole("alert")).toHaveCount(0);
  // Avoid writing invitation credentials to the host's clipboard.
  await owner.evaluate(() => {
    let copied;
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
      writeText: async value => { copied = value; }, readText: async () => copied,
    } });
  });
  await button(row, "Copy link").click();
  await expect(button(row, "Copied")).toBeVisible();
  expect(await owner.evaluate(() => navigator.clipboard.readText())).toBe(original);
  await button(row, "Hide link").click();
  await expect(input).toHaveCount(0);
  async function regenerate(confirm) {
    let message;
    owner.once("dialog", async dialog => {
      message = dialog.message();
      if (confirm) await dialog.accept();
      else await dialog.dismiss();
    });
    await button(row, "Regenerate link").click();
    expect(message).toMatch(/old link will stop working.*14 days/i);
    if (confirm) await expect(row.getByText(/Link regenerated/)).toBeVisible();
  }
  await regenerate(false);
  await expect(input).toHaveCount(0);
  expect((await preview(original)).status()).toBe(200);
  await regenerate(true);
  const replacement = await rowInput.inputValue();
  expect(replacement).not.toBe(original);
  expect((await preview(original)).status()).toBe(404);
  expect(await (await preview(replacement)).json()).toMatchObject({ email, role: "admin" });
  await capture(owner, "pending-invitation", [input]);
  await owner.reload();
  await button(row, "View link").click();
  await expect(rowInput).toHaveValue(replacement);
  await prisma.workspaceInvitation.update({ where: { token: token(replacement) }, data: { expiresAt: new Date(0) } });
  await owner.setViewportSize({ width: 390, height: 844 });
  await owner.reload();
  await expect(row.getByText(/^Expired /)).toBeVisible();
  await expect(button(row, "View link")).toHaveCount(0);
  await regenerate(true);
  expect(await owner.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const renewed = await rowInput.inputValue();
  expect(renewed).not.toBe(replacement);
  await capture(owner, "pending-invitation-mobile", [input]);
  owner.once("dialog", dialog => dialog.accept());
  await button(row, "Revoke").click();
  await expect(row).toHaveCount(0);
  await expect(input).toHaveCount(0);
  expect((await preview(renewed)).status()).toBe(404);
  const group = owner.getByRole("region", { name: "Invite multiple people" });
  const batch = ["alex@example.test", "riley@example.test", "sam@example.test"];
  // Reloading the page above also cleared the isolated clipboard.
  await owner.evaluate(() => {
    let copied;
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
      writeText: async value => { copied = value; }, readText: async () => copied,
    } });
  });
  await button(owner, "Invite multiple").click();
  const addresses = group.getByLabel("Email addresses");
  const role = group.getByLabel("Role for everyone");
  await expect(role).toHaveValue("viewer");
  await addresses.fill("Alex@example.test, riley@example.test; sam@example.test\ninvalid alex@example.test reviewer@example.test");
  await role.selectOption("editor");
  await button(group, "Review invitations").click();
  await expect(group.getByText("3 ready")).toBeVisible();
  for (const reason of ["Invalid email", "Duplicate", "Already a member"]) await expect(group.getByText(reason)).toBeVisible();
  expect(await prisma.workspaceInvitation.count({ where: { workspaceId: workspace.id, email: { in: batch } } })).toBe(0);
  await button(group, "Edit list").click();
  await expect(role).toHaveValue("editor");
  await button(group, "Review invitations").click();
  await expect(button(group, "Create 3 invite links")).toBeVisible();
  await capture(owner, "batch-review-mobile");
  expect(await owner.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await button(group, "Create 3 invite links").click();
  await expect(group.getByText("3 created")).toBeVisible();
  const first = button(group, "Copy link for alex@example.test");
  await first.click();
  await expect(first).toHaveText("Copied");
  const one = await owner.evaluate(() => navigator.clipboard.readText());
  await button(group, "Copy all links").click();
  await expect(group.getByText("Labeled invitation links copied.")).toBeVisible();
  const lines = (await owner.evaluate(() => navigator.clipboard.readText())).split("\n");
  expect(lines).toHaveLength(3);
  for (const [i, line] of lines.entries()) {
    const [email, url] = line.split(" — ");
    expect(email).toBe(batch[i]);
    expect(new URL(url).origin).toBe(origin);
    if (!i) expect(url).toBe(one);
    expect(await (await preview(url)).json()).toMatchObject({ email, role: "editor" });
  }
  expect(await owner.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await owner.setViewportSize({ width: 1440, height: 1000 });
  await capture(owner, "batch-results-desktop");
  for (const email of batch) {
    const invite = owner.getByRole("group", { name: "Invitation for " + email, exact: true });
    await expect(invite).toBeVisible();
    owner.once("dialog", dialog => dialog.accept());
    await button(invite, "Revoke").click();
    await expect(button(group, "Copy link for " + email)).toHaveCount(0);
  }
  await expect(button(group, "Copy all links")).toHaveCount(0);
  await button(group, "Done").click();
  await expect(group).toHaveCount(0);
  console.log("Bulk invitation UI passed for mixed lists, confirmation, private links, copying, revocation and mobile layout.");
  console.log("Workspace UI passed for signup, account switching, pending link retrieval, copying, rotation, expiry and revocation.");
}
