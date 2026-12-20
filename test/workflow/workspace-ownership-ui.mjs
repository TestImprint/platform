import { join } from "node:path";
import { expect } from "playwright/test";
import { ownershipFixture } from "../fixtures/workspace-ownership-fixture.mjs";

export async function checkWorkspaceOwnership({ browser, origin, prisma, createSessionToken, output, errors }) {
  const { team, owner, admin, operator, other } = await ownershipFixture(prisma);
  const settings = origin + "/dashboard/settings?tab=team";
  const contexts = [];
  async function signedIn(user, workspace = team) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
    contexts.push(context);
    await context.addCookies([{ name: "session", value: await createSessionToken(user.id, workspace.id), url: origin }]);
    const page = await context.newPage();
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(settings);
    return page;
  }
  const button = (scope, name) => scope.getByRole("button", { name, exact: true });
  const field = (scope, name) => scope.getByLabel(name, { exact: true });
  const dialog = (page, name) => page.getByRole("dialog", { name, exact: true });
  const capture = async (page, name) => {
    if (output) await page.screenshot({ path: join(output, name + ".png"), animations: "disabled" });
  };
  async function confirm(form, user, submit) {
    const slug = field(form, "Confirm workspace slug");
    await slug.fill(other.slug);
    await expect(button(form, submit)).toBeDisabled();
    await slug.fill(team.slug);
    await field(form, "Current password").fill(user.password);
    await button(form, submit).click();
    await expect(form).toBeHidden();
  }
  try {
    const sender = await signedIn(owner);
    await expect(button(sender, "Transfer ownership")).toBeVisible();
    await expect(button(sender, "Administration")).toHaveCount(0);
    async function start() {
      await button(sender, "Transfer ownership").click();
      const request = dialog(sender, "Transfer ownership");
      await field(request, "New owner").selectOption({ label: admin.email });
      await expect(request).toContainText("API keys");
      return request;
    }
    const request = await start();
    await capture(sender, "ownership-request");
    await field(request, "Confirm workspace slug").fill(team.slug);
    await field(request, "Current password").fill(admin.password);
    await button(request, "Request transfer").click();
    await expect(request.getByRole("alert")).toBeVisible();
    await expect(field(request, "Current password")).toHaveValue("");
    await confirm(request, owner, "Request transfer");
    await button(sender, "Cancel transfer").click();
    await confirm(await start(), owner, "Request transfer");
    await expect(button(sender, "Cancel transfer")).toBeVisible();

    const recipient = await signedIn(admin);
    await expect(button(recipient, "Review transfer")).toBeVisible();
    await expect(button(recipient, "Administration")).toHaveCount(0);
    await expect(button(recipient, "Transfer ownership")).toHaveCount(0);
    await recipient.setViewportSize({ width: 390, height: 844 });
    await button(recipient, "Review transfer").click();
    const review = dialog(recipient, "Review transfer");
    await expect(review).toContainText(owner.email);
    await expect(review).toContainText(admin.email);
    expect(await review.evaluate(element => element.scrollWidth <= element.clientWidth && element.clientWidth <= innerWidth)).toBe(true);
    await capture(recipient, "ownership-accept-mobile");
    await confirm(review, admin, "Accept transfer");
    await expect(button(recipient, "Permissions for " + owner.email)).toBeVisible();
    await sender.reload();
    await expect(sender.getByText(/Only workspace owners can invite members/)).toBeVisible();
    await expect(button(sender, "Transfer ownership")).toHaveCount(0);

    const supervisor = await signedIn(operator, other);
    await button(supervisor, "Administration").click();
    await supervisor.getByRole("link", { name: "Workspaces", exact: true }).click();
    await expect(supervisor).toHaveURL(origin + "/dashboard/admin/workspaces");
    await field(supervisor, "Search workspaces").fill(team.slug);
    await button(supervisor, "Search").click();
    const results = supervisor.getByRole("list", { name: "Workspaces", exact: true }).getByRole("listitem");
    await expect(results).toHaveCount(1);
    await expect(results).toContainText(team.name);
    await button(results, "Recover ownership").click();
    const recover = dialog(supervisor, "Recover ownership");
    await expect(recover).toContainText(admin.email);
    await field(recover, "New owner").selectOption({ label: owner.email });
    await field(recover, "Recovery reason").fill("Recovery approved after a staffing change");
    await capture(supervisor, "ownership-recovery");
    await confirm(recover, operator, "Confirm recovery");
    await expect(supervisor.getByText(/Ownership recovered/)).toBeVisible();
    await sender.reload();
    await expect(button(sender, "Permissions for " + admin.email)).toBeVisible();
    await recipient.reload();
    await expect(recipient.getByText(/Only workspace owners can invite members/)).toBeVisible();
    console.log("Ownership UI passed for request, cancellation, mobile acceptance and super-admin recovery.");
  } finally {
    await Promise.all(contexts.map(context => context.close()));
  }
}
