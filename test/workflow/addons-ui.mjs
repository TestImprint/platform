import { join } from "node:path";
import { readFile } from "node:fs/promises";
import { expect } from "playwright/test";
import { builtInAddons } from "../../src/lib/addons.ts";
import { checkRecorderInspector } from "./recorder-inspector-ui.mjs";

export async function checkAddons({ context, origin, output, errors }) {
  const page = await context.newPage();
  page.on("pageerror", error => errors.push(error.message));
  const [selector, repeat, navigation, coach] = builtInAddons;
  const button = name => page.getByRole("button", { name, exact: true });
  const card = addon => page.getByRole("article", { name: addon.name, exact: true });
  const action = (addon, name) => card(addon).getByRole("button", { name, exact: true });
  const list = async () => (await (await context.request.get(origin + "/api/addons")).json()).addons;
  const upload = async manifest => page.getByLabel("Import JSON", { exact: true }).setInputFiles({
    name: "checkout.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(manifest)),
  });
  const snapshot = async name => {
    if (output) await page.screenshot({ path: join(output, name + ".png"), fullPage: true, animations: "disabled" });
  };

  async function enable(addon) {
    await action(addon, "Enable").click();
    await expect(action(addon, "Disable")).toBeEnabled();
  }

  async function remove(addon) {
    await action(addon, "Remove").click();
    await action(addon, "Confirm removal").click();
    await expect(card(addon)).toHaveCount(0);
  }

  async function configureAndRestore(addon, updated, edit) {
    await action(addon, "Configure").click();
    const save = action(addon, "Save changes");
    await expect(save).toBeDisabled();
    await edit(card(addon), save);
    await expect(card(addon).getByText("Sample preview", { exact: true })).toBeVisible();
    await save.click();
    await expect(action(addon, "Enable")).toBeEnabled();
    const installed = await list();
    expect(installed.find(item => item.manifest.id === addon.id)).toMatchObject({ enabled: false, manifest: updated });
    expect(installed.filter(item => item.enabled)).toHaveLength(3);
    await action(addon, "Roll back").click();
    await action(addon, "Confirm rollback").click();
    await expect(action(addon, "Enable")).toBeEnabled();
    expect((await list()).find(item => item.manifest.id === addon.id)).toMatchObject({ enabled: false, manifest: addon });
    await enable(addon);
  }

  try {
    await page.goto(origin + "/dashboard/settings?tab=addons");
    await expect(page.getByRole("heading", { name: "Recorder add-ons" })).toBeVisible();
    for (const addon of builtInAddons) await expect(button("Review " + addon.name)).toBeEnabled();
    await snapshot("addons-catalog");
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.locator("html").evaluate(el => el.scrollWidth)).toBeLessThanOrEqual(390);
    await snapshot("addons-catalog-mobile");
    await page.setViewportSize({ width: 1440, height: 1000 });

    for (const [index, addon] of builtInAddons.entries()) {
      await button("Review " + addon.name).click();
      await expect(page.getByRole("heading", { name: "Review add-on" })).toBeVisible();
      await expect(page.getByText(addon.capabilities[0], { exact: true })).toBeVisible();
      await expect(page.getByText("Sample preview", { exact: true })).toBeVisible();
      expect(await list()).toHaveLength(index);
      if (addon === selector) await snapshot("addons-review");
      await button("Install add-on").click();
      await expect(action(addon, "Enable")).toBeEnabled();
      expect((await list()).find(item => item.manifest.id === addon.id)).toMatchObject({ enabled: false, manifest: addon });
      await enable(addon);
    }
    await page.reload();
    await expect(button("Disable")).toHaveCount(4);
    await snapshot("addons-active");
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.locator("html").evaluate(el => el.scrollWidth)).toBeLessThanOrEqual(390);
    await snapshot("addons-active-mobile");
    await page.setViewportSize({ width: 1440, height: 1000 });

    const downloaded = page.waitForEvent("download");
    await action(selector, "Export JSON").click();
    const manifest = JSON.parse(await readFile(await (await downloaded).path(), "utf8"));
    expect(manifest).toEqual(selector);
    await configureAndRestore(selector, {
      recorder: { preferredAttributes: ["data-test", "data-cy"], warnOnMultipleMatches: false },
    }, async (panel, save) => {
      const attributes = panel.getByRole("textbox", { name: "Preferred attributes" });
      await attributes.fill("value");
      await expect(save).toBeDisabled();
      await attributes.fill("data-test, data-cy");
      await panel.getByRole("checkbox", { name: "Warn on multiple matches" }).uncheck();
      await expect(panel.getByText('[data-test="checkout"]')).toBeVisible();
    });
    await configureAndRestore(repeat, { repeatClicks: { windowMs: 800 } }, async (panel, save) => {
      const interval = panel.getByRole("spinbutton", { name: "Click interval (ms)" });
      await interval.fill("99");
      await expect(save).toBeDisabled();
      await interval.fill("800");
      await expect(panel.getByText(/within 800 ms/)).toBeVisible();
    });
    await configureAndRestore(navigation, {
      navigationWatch: { warnOnHttp: false, warnOnHostChange: true },
    }, async (panel, save) => {
      await panel.getByLabel("Warn on HTTP navigation").uncheck();
      const hosts = panel.getByLabel("Warn on hostname changes");
      await hosts.uncheck();
      await expect(save).toBeDisabled();
      await hosts.check();
    });
    await configureAndRestore(coach, { assertionCoach: { checkAfterLastAction: false } }, async panel => {
      await panel.getByLabel("Check after the last action").uncheck();
    });
    expect((await list()).filter(item => item.enabled)).toHaveLength(4);
    await checkRecorderInspector({ context, origin, output, errors, advisor: true });

    // A custom selector advisor conflicts only with the built-in selector advisor.
    await upload({ ...manifest, script: "unsupported" });
    await expect(page.getByRole("alert").first()).toBeVisible();
    expect(await list()).toHaveLength(4);
    await page.setViewportSize({ width: 390, height: 844 });
    const custom = { ...manifest, id: "checkout.rules", name: "Checkout rules" };
    await upload(custom);
    await expect(page.getByRole("heading", { name: "Review add-on" })).toBeVisible();
    expect(await page.locator("html").evaluate(el => el.scrollWidth)).toBeLessThanOrEqual(390);
    await snapshot("addons-mobile");
    await button("Install add-on").click();
    await expect(card(custom).getByText(/Disable Selector Advisor first/)).toBeVisible();
    await expect(action(custom, "Enable")).toBeDisabled();
    await action(selector, "Disable").click();
    await enable(custom);
    await expect(action(selector, "Enable")).toBeDisabled();
    expect((await list()).filter(item => item.enabled)).toHaveLength(4);
    await remove(custom);
    for (const addon of builtInAddons) await remove(addon);
    await expect.poll(list).toHaveLength(0);
    console.log("Add-on catalog, concurrent capabilities, settings, rollback, live advice, import and removal passed.");
  } finally {
    await page.close();
  }
}
