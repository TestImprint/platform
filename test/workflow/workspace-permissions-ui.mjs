import { join } from "node:path";
import { expect } from "playwright/test";

export async function checkWorkspacePermissions({ browser, owner, origin, workspace, prisma, createSessionToken, output, errors }) {
  const email = "permissions@example.test";
  const member = await prisma.user.create({ data: {
    email, name: "Asha Patel", password: "unused", workspace: workspace.name,
    memberships: { create: { workspaceId: workspace.id, role: "viewer" } },
  } });
  const session = await browser.newContext();
  try {
    await session.addCookies([{ name: "session", value: await createSessionToken(member.id, workspace.id), url: origin }]);
    const teammate = await session.newPage();
    teammate.on("pageerror", error => errors.push(error.message));
    const team = origin + "/dashboard/settings?tab=team";
    const open = owner.getByRole("button", { name: "Permissions for " + email });
    const dialog = owner.getByRole("dialog", { name: "Member permissions" });
    const option = name => dialog.getByRole("combobox", { name, exact: true });
    const button = name => dialog.getByRole("button", { name, exact: true });
    const save = button("Save permissions");
    const record = { name: "Record a test", exact: true };
    const execute = { name: "Run a suite", exact: true };

    await teammate.goto(team);
    await expect(teammate.getByRole("main").getByText(email, { exact: true })).toBeVisible();
    await expect(teammate.getByRole("button", { name: /^Permissions for / })).toHaveCount(0);
    await teammate.getByRole("button", { name: "Public dashboard", exact: true }).click();
    await expect(teammate.getByText(/Ask your workspace owner for access/)).toBeVisible();
    await expect(teammate.getByLabel("Enable public dashboard")).toHaveCount(0);
    await owner.goto(team);
    await expect(open).toBeVisible();
    await expect(owner.getByRole("button", { name: "Permissions for ui@workflow.test" })).toHaveCount(0);
    await open.click();
    await expect(option("Base role")).toHaveValue("viewer");
    await expect(save).toBeDisabled();
    await option("Execute runs").selectOption("allow");
    const accessUrl = `**/api/workspaces/${workspace.id}/members/*`;
    await owner.route(accessUrl, route => route.fulfill({ status: 503, json: { error: "Access update interrupted" } }));
    await save.click();
    await expect(dialog.getByRole("alert")).toHaveText("Access update interrupted");
    await expect(option("Execute runs")).toHaveValue("allow");
    await owner.unroute(accessUrl);
    await save.click();
    await expect(dialog).toBeHidden();
    await expect(owner.getByText("1 custom permission", { exact: true })).toBeVisible();
    if (output) await owner.screenshot({ path: join(output, "team-permissions.png"), fullPage: true, animations: "disabled" });
    await teammate.goto(team);
    await teammate.getByText("My custom permissions (1)").click();
    await expect(teammate.getByText("Execute runs · Allowed")).toBeVisible();
    await teammate.goto(origin + "/dashboard");
    await expect(teammate.getByRole("link", execute)).toBeVisible();
    await expect(teammate.getByRole("button", record)).toBeDisabled();

    await owner.reload();
    await open.click();
    await expect(option("Execute runs")).toHaveValue("allow");
    await option("Base role").selectOption("editor");
    await expect(option("Execute runs")).toHaveValue("default");
    await option("Edit flows").selectOption("deny");
    await expect(dialog.getByText("Blocked until Edit flows is allowed.")).toBeVisible();
    if (output) await owner.screenshot({ path: join(output, "member-permissions.png"), animations: "disabled" });
    await owner.setViewportSize({ width: 390, height: 844 });
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth && el.clientWidth <= innerWidth)).toBe(true);
    if (output) await owner.screenshot({ path: join(output, "member-permissions-mobile.png"), animations: "disabled" });
    await save.click();
    await expect(dialog).toBeHidden();
    expect(await owner.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    if (output) await owner.screenshot({ path: join(output, "team-permissions-mobile.png"), fullPage: true, animations: "disabled" });
    await teammate.reload();
    await expect(teammate.getByRole("button", record)).toBeDisabled();
    await expect(teammate.getByRole("link", execute)).toBeVisible();

    await open.click();
    await expect(option("Base role")).toHaveValue("editor");
    await expect(option("Edit flows")).toHaveValue("deny");
    await button("Reset to role defaults").click();
    await expect(dialog.getByText("Blocked until Edit flows is allowed.")).toHaveCount(0);
    await button("Cancel").click();
    await expect(open).toBeFocused();
    await open.click();
    await expect(option("Edit flows")).toHaveValue("deny");
    await button("Reset to role defaults").click();
    await save.click();
    await expect(dialog).toBeHidden();
    await teammate.reload();
    await expect(teammate.getByRole("link", record)).toBeVisible();
    await expect(owner.getByText("1 custom permission", { exact: true })).toHaveCount(0);
  } finally {
    await session.close();
    await owner.setViewportSize({ width: 1440, height: 1000 });
  }
}
