import { join } from "node:path";
import { expect } from "playwright/test";

export async function checkSiteTour({ page, origin, output }) {
  const trigger = page.getByRole("button", { name: "Help and preferences" });
  const startTour = async () => {
    await trigger.click();
    await page.getByRole("button", { name: "Take a tour" }).click();
  };
  const tour = page.getByRole("dialog", { name: "Workspace tour" });
  const next = tour.getByRole("button", { name: "Next" });
  const back = tour.getByRole("button", { name: "Back" });
  const library = page.getByRole("button", { name: "Test library" });
  const viewport = page.viewportSize();

  await expect(page).toHaveURL(`${origin}/dashboard`);
  await expect(tour).toHaveCount(0);
  await expect(library).toHaveAttribute("aria-expanded", "false");
  await startTour();
  await expect(next).toBeFocused();
  await expect(back).toBeDisabled();
  await expect(tour).toContainText("Step 1 of 9");
  await page.keyboard.press("Tab");
  await expect(tour.getByRole("button", { name: "Close tour" })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(next).toBeFocused();
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("dialog", { name: "Search workspace" })).toHaveCount(0);
  await page.keyboard.press("ArrowRight");
  await expect(tour.getByRole("heading")).toContainText("dashboard");
  await back.click();
  await expect(tour).toContainText("Step 1 of 9");
  await expect(next).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();

  await startTour();
  for (const title of ["dashboard", "automated tests", "test cases", "suites", "run", "failures", "release", "Search"]) {
    await next.click();
    await expect(tour.getByRole("heading")).toContainText(title);
    if (title === "test cases") {
      await expect(tour).toContainText("Playwright, pytest or .NET");
      await expect(tour).toContainText("Export");
      if (output) await page.screenshot({ path: join(output, "tour-cases.png"), animations: "disabled" });
    }
  }
  await tour.getByRole("button", { name: "Finish" }).click();
  await expect(trigger).toBeFocused();
  await expect(library).toHaveAttribute("aria-expanded", "false");

  // The tour temporarily exposes the real drawer, without opening a second modal.
  await page.setViewportSize({ width: 320, height: 568 });
  await startTour();
  await next.click();
  await next.click();
  await next.click();
  await expect(tour.getByRole("heading")).toHaveText("Explore test cases");
  await expect(page.getByRole("link", { name: "Test Cases", includeHidden: true })).toBeInViewport({ ratio: 1 });
  await expect(next).toBeInViewport({ ratio: 1 });
  if (output) await page.screenshot({ path: join(output, "tour-phone.png"), animations: "disabled" });
  await tour.getByRole("button", { name: "Skip tour" }).click();
  await expect(trigger).toBeFocused();
  await expect(page.getByRole("navigation", { name: "Workspace navigation" })).toBeHidden();
  await expect(page).toHaveURL(`${origin}/dashboard`);
  await page.setViewportSize(viewport);

  // A tour from another page must leave the route and unsaved fields intact.
  const editor = await page.context().newPage();
  try {
    await editor.goto(`${origin}/dashboard/test-cases`);
    const draft = editor.getByPlaceholder("New test case title");
    await draft.fill("Unsaved case");
    await editor.getByRole("button", { name: "Help and preferences" }).click();
    await editor.getByRole("button", { name: "Take a tour" }).click();
    await editor.keyboard.press("ArrowRight");
    await editor.getByRole("button", { name: "Close tour" }).click();
    await expect(editor).toHaveURL(`${origin}/dashboard/test-cases`);
    await expect(draft).toHaveValue("Unsaved case");
    await expect(editor.getByRole("button", { name: "Test library" })).toHaveAttribute("aria-expanded", "true");
  } finally {
    await editor.close();
  }
}
