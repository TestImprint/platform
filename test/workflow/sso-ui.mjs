import { expect } from "playwright/test";
import { join } from "node:path";

// Disposable owner session and database supplied by workflow-ui. The protocol
// round trip is covered by sso.mjs with a signed, local Entra fixture.
export async function checkSingleSignOn({ browser, owner, origin, workspace, prisma, output }) {
  const settings = origin + "/dashboard/settings?tab=sso";
  const button = name => owner.getByRole("button", { name, exact: true });
  const input = name => owner.getByLabel(name, { exact: true });
  const capture = async name => {
    if (output) await owner.screenshot({ path: join(output, name + ".png"), animations: "disabled", fullPage: true });
  };
  await owner.setViewportSize({ width: 1440, height: 960 });
  await owner.goto(origin + "/dashboard/settings");
  await button("Single sign-on").click();
  await expect(owner).toHaveURL(settings);
  await button("Add provider").click();
  await expect(input("Identity provider")).toHaveValue("entra");
  await expect(input("Email domains")).toHaveValue("workflow.test");
  await capture("sso-entra");
  await input("Identity provider").selectOption("saml");
  await expect(input("Identity provider metadata URL")).toBeVisible();
  await input("Identity provider").selectOption("oidc");
  await expect(input("Issuer URL")).toBeVisible();
  await input("Identity provider").selectOption("entra");
  const tenant = "12345678-abcd-1234-0000-123456789abc";
  const client = "abcdef12-3456-7890-0000-123456789abc";
  await input("Directory (tenant) ID").fill(tenant);
  await input("Application (client) ID").fill(client);
  await input("Client secret value").fill("temporary-entra-test-value");
  await button("Save connection").click();
  await expect(button("Enable")).toBeDisabled();
  const connection = await prisma.ssoConnection.findFirstOrThrow({ where: { workspaceId: workspace.id } });
  expect(connection.issuerUrl).toBe("https://login.microsoftonline.com/" + tenant + "/v2.0");
  expect(connection.clientId).toBe(client);
  expect(connection.enabled).toBe(false);
  expect(connection.enforce).toBe(false);
  const path = "/api/auth/sso/" + connection.id;
  await expect(input("Web redirect URI")).toHaveValue(origin + path + "/callback");
  await expect(owner.getByRole("link", { name: "Test connection" })).toHaveAttribute("href", path + "/test");
  await capture("sso-connect");
  await button("Edit").click();
  await expect(input("Client secret value")).toHaveValue("");
  await button("Save changes").click();
  await expect(button("Enable")).toBeDisabled();
  await owner.setViewportSize({ width: 390, height: 844 });
  await owner.goto(settings + "&ssoResult=success");
  await expect(button("Enable")).toBeDisabled();
  expect(await owner.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await owner.goto(settings);
  await expect(button("Enable")).toBeDisabled();
  await capture("sso-mobile");

  await prisma.ssoConnection.update({ where: { id: connection.id }, data: { lastTestedAt: new Date() } });
  await owner.goto(settings + "&ssoResult=success");
  await button("Enable").click();
  await expect(button("Disable")).toBeVisible();
  await expect(owner.getByRole("link", { name: "Connect account" })).toHaveAttribute("href", path + "/link");
  await prisma.account.create({ data: { type: "sso", provider: "sso:" + connection.id, userId: workspace.ownerId, providerAccountId: "fixture-subject" } });
  const guest = await browser.newContext();
  try {
    const page = await guest.newPage();
    await page.goto(origin + "/signin");
    await page.getByLabel("Work email").fill("ui@workflow.test");
    await expect(page.getByRole("link", { name: "Continue with Microsoft Entra ID" })).toHaveAttribute("href", path + "/start");
    await page.getByLabel("Work email").fill("another@workflow.test");
    await expect(page.getByRole("link", { name: "Continue with Microsoft Entra ID" })).toHaveCount(0);
  } finally {
    await guest.close();
  }
  await button("Disable").click();
  await expect(button("Enable")).toBeEnabled();
  await button("Remove").click();
  await button("Confirm removal").click();
  await expect(owner.getByText("Sign in with Microsoft Entra ID", { exact: true })).toBeVisible();
  expect(await prisma.ssoConnection.count({ where: { workspaceId: workspace.id } })).toBe(0);
  console.log("SSO UI passed for Entra setup, tested enablement, linking, discovery, editing, disabling and removal.");
}
