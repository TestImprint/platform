import assert from "node:assert/strict";
import { join } from "node:path";
import { expect } from "playwright/test";

export async function checkAISettings({ page, origin, output }) {
  const viewport = page.viewportSize();
  const button = name => page.getByRole("button", { name, exact: true });
  const choices = page.getByRole("group", { name: "Choose AI provider" });
  const provider = name => choices.getByRole("button", { name: new RegExp("^" + name + "\\b") });
  const automatic = page.getByRole("checkbox", { name: /Allow automatic failure analysis/ });
  const key = name => page.getByLabel(name + " API key", { exact: true });
  const model = page.getByLabel("Model ID", { exact: true });
  const fixture = "dummy-fixture-key-";
  async function settings() {
    const result = await page.context().request.get(origin + "/api/ai/settings");
    assert.equal(result.status(), 200);
    const data = await result.json();
    assert(!JSON.stringify(data).includes(fixture));
    assert(!(await page.content()).includes(fixture));
    for (const item of data.saved) assert.deepEqual(Object.keys(item).sort(), ["automatic", "model", "provider"]);
    return data;
  }
  async function activate(name) {
    await expect(key(name)).toHaveAttribute("type", "password");
    await expect(automatic).not.toBeChecked();
    await button("Save and activate").click();
    await expect(page.getByText(name + " is active for this workspace.", { exact: true })).toBeVisible();
    await expect(provider(name)).toContainText("Active");
    await expect(key(name)).toHaveValue("");
    const state = await settings();
    assert.equal(state.source, "workspace");
    assert.equal(state.provider, name.toLowerCase());
    assert(state.saved.every(item => !item.automatic));
  }
  async function capture(name) {
    const bounds = await choices.evaluate(element => {
      const fieldset = element.closest("fieldset");
      return [document.documentElement, fieldset, ...element.querySelectorAll("button")].map(node =>
        [node.scrollWidth, node.clientWidth]);
    });
    for (const [scroll, width] of bounds) assert(scroll <= width + 1, name + " overflows horizontally by " + (scroll - width));
    if (output) await page.screenshot({ path: join(output, name + ".png"), animations: "disabled", fullPage: true });
  }

  // Saving must not contact a provider. Block even an accidental connection test.
  const testEndpoint = "**/api/ai/settings/test";
  let testAttempts = 0;
  await page.route(testEndpoint, route => { testAttempts++; return route.abort(); });
  try {
    await page.getByRole("link", { name: "Open settings" }).click();
    await button("AI providers").click();
    await expect(page).toHaveURL(origin + "/dashboard/settings?tab=ai");
    await expect(page.getByText("No server key configured")).toBeVisible();
    await expect(choices.getByRole("button")).toHaveCount(4);
    await expect(provider("Anthropic")).toHaveAttribute("aria-pressed", "true");
    await button("Save and activate").click();
    await expect(page.getByText("Enter a model ID and an API key.")).toBeVisible();
    await key("Anthropic").fill(fixture + "discard");
    await provider("OpenAI").click();
    await expect(key("OpenAI")).toHaveValue("");
    await provider("Anthropic").click();
    await expect(key("Anthropic")).toHaveValue("");
    await model.fill("claude-fixture");
    await key("Anthropic").fill(fixture + "anthropic");
    await activate("Anthropic");
    await page.reload();
    await expect(model).toHaveValue("claude-fixture");
    await expect(key("Anthropic")).toHaveValue("");
    await expect(automatic).not.toBeChecked();
    await capture("ai-providers-desktop");

    for (const name of ["OpenAI", "OpenRouter", "DeepSeek"]) {
      await provider(name).click();
      await expect(key(name)).toHaveValue("");
      if (name === "OpenRouter") await expect(model).toHaveValue(/.+\/.+/);
      await key(name).fill(fixture + name.toLowerCase());
      await activate(name);
    }
    await provider("Anthropic").click();
    await expect(model).toHaveValue("claude-fixture");
    await expect(key("Anthropic")).toHaveValue("");
    await activate("Anthropic"); // reuse a saved key without resubmitting it
    assert.equal((await settings()).saved.length, 4);
    await page.setViewportSize({ width: 375, height: 812 });
    await capture("ai-providers-mobile");
    await page.setViewportSize({ width: 320, height: 640 });
    await capture("ai-providers-narrow");
    await button("Turn off workspace AI").click();
    await button("Confirm").click();
    await expect(page.getByText("AI is off", { exact: true })).toBeVisible();
    assert.equal((await settings()).saved.length, 4);
    await button("Remove key").click();
    await button("Cancel").click();
    await activate("Anthropic");
    for (const name of ["Anthropic", "OpenAI", "OpenRouter", "DeepSeek"]) {
      await provider(name).click();
      await button("Remove key").click();
      await button("Confirm").click();
      await expect(page.getByText(name + " key removed.")).toBeVisible();
      await expect(provider(name)).toContainText("No key");
      await expect(key(name)).toHaveValue("");
      await expect(page.getByText("AI is off", { exact: true })).toBeVisible();
    }
    await button("Use server defaults").click();
    await button("Confirm").click();
    await expect(page.getByText("No server key configured")).toBeVisible();
    const state = await settings();
    assert.equal(state.source, "server");
    assert.deepEqual(state.saved, []);
    assert.equal(testAttempts, 0);
  } finally {
    await page.unroute(testEndpoint);
    await page.setViewportSize(viewport);
  }
  await page.goto(origin + "/dashboard");
  await expect(button("Test library")).toHaveAttribute("aria-expanded", "false");
  await expect(button("Try with demo data")).toBeVisible();
  console.log("AI settings UI passed for saved providers, private keys, manual-only defaults, switching, removal and mobile layout.");
}
