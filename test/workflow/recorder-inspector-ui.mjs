import { createServer } from "node:http";
import { join } from "node:path";
import { expect } from "playwright/test";

// A self-contained recording target. Only the remote browser visits this server.
const checkout = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Fieldwork | Checkout</title>
<style>
  *{box-sizing:border-box}body{margin:0;color:#193c33;background:#faf9f5;font:18px Arial,sans-serif}
  header,main,article,footer,button{display:flex;align-items:center;justify-content:space-between}
  header{padding:0 84px;height:92px;border-bottom:1px solid #dddeda;background:white}
  header b,h1,h2{font: bold 34px Georgia,serif;margin:0}header b:before{content:"✳";color:#be562f;margin-right:10px}
  small,p{font-size:17px;line-height:1.55;color:#55675f}main{margin:56px 84px;align-items:start}
  section{width:558px}h1{font-size:44px}p{margin:14px 0 32px}
  button{width:100%;background:white;color:inherit;border:1px solid #cfd6cf;border-radius:12px;height:82px;
    padding:0 24px;font:bold 19px Arial;cursor:pointer}button *{pointer-events:none}
  section button{margin:14px 0;gap:16px}button span{margin-right:auto;text-align:left}
  button small,article small{display:block;font-weight:400}section button:before{content:"";width:14px;height:14px;border:2px solid #a7b6ad;border-radius:50%}
  [aria-pressed=true]{background:#e9f3e9;border:2px solid #28644c}
  button[aria-pressed=true]:before{background:#28644c;border-color:white;outline:2px solid #28644c}
  #delivery-note{max-width:485px;margin-top:30px}aside{width:468px;padding:32px;background:white;border:1px solid #e4e4dc;border-radius:16px;box-shadow:0 12px 36px #2433200a}
  h2{font-size:28px;margin-bottom:22px}article{margin:16px 0;gap:20px}article b{margin-right:auto}
  i{display:grid;place-items:center;background:#ece8df;width:76px;height:80px;border-radius:9px}
  i:before{content:"✳";display:grid;place-items:center;width:42px;height:57px;color:#ffedbe;background:#b6522d;border-left:4px solid #823018;border-radius:2px 4px 4px 2px;box-shadow:2px 3px 5px #46342430;transform:rotate(-8deg)}
  article+article i:before{background:#335348;border-color:#213d35;transform:rotate(6deg)}
  footer{border-top:1px solid #dddeda;margin:24px 0;padding-top:22px;font-size:22px}
  #checkout{background:#1d503e;color:white;border:0;height:58px;justify-content:center}
</style>
<header><b>Fieldwork</b><small>Bag &nbsp; / &nbsp; <strong>Delivery</strong> &nbsp; / &nbsp; Payment</small></header>
<main><section><h1>Choose delivery</h1><p>Shipping to Portland, Oregon</p>
  <button id="standard-delivery" aria-pressed="true"><span>Standard delivery<small>3 to 5 business days</small></span>Free</button>
  <button id="express-delivery" data-qa="express" aria-pressed="false"><span>Express delivery<small>1 to 2 business days</small></span>$8.00</button>
  <p id="delivery-note">Free returns within 30 days of delivery. A prepaid return label is included in every box.</p>
</section><aside><h2>Order summary</h2>
  <article><i></i><b>Studio notebook<small>Clay &nbsp; / &nbsp; Dotted</small></b>$24.00</article>
  <article><i></i><b>Pocket journal<small>Pine &nbsp; / &nbsp; Lined</small></b>$18.00</article>
  <footer>Total <b id="total">$42.00</b></footer><button id="checkout">Continue to payment &nbsp; →</button>
</aside></main>
<script>
  const options = document.querySelectorAll('section button')
  for (const option of options) option.onclick = () => {
    for (const button of options) button.setAttribute('aria-pressed', button === option)
    document.getElementById('total').textContent = option === options[0] ? '$42.00' : '$50.00'
  }
</script></html>`;

export async function checkRecorderInspector({ context, origin, output, errors, advisor = false }) {
  const page = await context.newPage();
  page.on("pageerror", error => errors.push(error.message));
  const fixture = createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(checkout);
  });
  try {
    await new Promise((resolve, reject) => {
      fixture.once("error", reject);
      fixture.listen(0, "127.0.0.1", resolve);
    });
    // Measure the same markup at the remote viewport to account for font differences in CI.
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.setContent(checkout);
    const target = await page.evaluate(() => {
      const center = id => {
        const rect = document.getElementById(id).getBoundingClientRect();
        return [rect.x + rect.width / 2, rect.y + rect.height / 2];
      };
      const range = document.createRange();
      const note = document.getElementById("delivery-note").firstChild;
      range.setStart(note, 0);
      range.setEnd(note, note.data.indexOf(" in every box"));
      const lines = [...range.getClientRects()];
      const first = lines[0], last = lines.at(-1);
      return {
        express: center("express-delivery"), standard: center("standard-delivery"), checkout: center("checkout"),
        start: [first.left + 1, first.y + first.height / 2], end: [last.right - 1, last.y + last.height / 2],
        selected: range.toString(), lineCount: lines.length,
      };
    });

    const desktop = { width: 1540, height: 960 };
    const mobile = { width: 390, height: 844 };
    const recorder = `${origin}/dashboard/cloud-recorder`;
    const button = name => page.getByRole("button", { name, exact: true });
    const url = page.getByLabel("Recording URL", { exact: true });
    const startRecording = button("Start recording");
    const stopRecording = button("Stop recording");
    const saveFlow = button("Save Flow");
    const flowName = page.getByPlaceholder("Flow name…");
    const steps = page.getByRole("list", { name: "Recorded steps" }).getByRole("listitem");
    const canvas = page.locator("canvas");
    const fitsViewport = async () => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    };
    const point = async ([x, y]) => {
      await canvas.scrollIntoViewIfNeeded();
      const box = await canvas.boundingBox();
      return [box.x + x * box.width / 1280, box.y + y * box.height / 720];
    };
    await page.setViewportSize(desktop);
    let meId;
    if (!advisor) {
      // Only the permission display is simulated. The recording below uses the real owner session.
      const me = await (await context.request.get(origin + "/api/auth/me")).json();
      meId = me.id;
      const viewer = { ...me, activeWorkspace: { ...me.activeWorkspace, role: "viewer", permissions: ["read"] } };
      await page.route("**/api/auth/me", route => route.fulfill({ json: viewer }));
      await page.goto(recorder);
      await expect(page.getByRole("main").getByText(/permission/i)).toBeVisible();
      await expect(url).toBeDisabled();
      await expect(startRecording).toBeDisabled();
      await page.unroute("**/api/auth/me");
    }
    await page.goto(recorder);
    await expect(page.getByRole("heading", { name: "Cloud Recorder", level: 1, exact: true })).toBeVisible();
    await expect(url).toBeEnabled();
    if (!advisor) {
      for (const [size, viewport] of [["desktop", desktop], ["mobile", mobile]]) {
        await page.setViewportSize(viewport);
        await expect(url).toBeInViewport();
        await expect(startRecording).toBeInViewport();
        await expect(startRecording).toBeDisabled();
        await expect(steps).toHaveCount(0);
        await fitsViewport();
        if (output) await page.screenshot({ path: join(output, `recorder-ready-${size}.png`), fullPage: true, animations: "disabled" });
      }
      await url.fill("ftp://example.test/checkout");
      await expect(startRecording).toBeDisabled();
      await url.fill("https://user:pass@example.test");
      await expect(startRecording).toBeDisabled();
      await expect(page.getByRole("main").getByRole("alert")).toContainText("Remove the username and password");
      await url.fill("example.test/checkout");
      await expect(startRecording).toBeEnabled();
      await page.setViewportSize(desktop);
    }
    const checkoutUrl = `http://127.0.0.1:${fixture.address().port}/checkout`;
    await url.fill(checkoutUrl);
    await startRecording.click();
    await expect(steps).toHaveCount(1, { timeout: 20000 });
    await expect(steps.first()).toContainText(checkoutUrl);
    await expect(canvas).toBeVisible();
    await expect(stopRecording).toBeEnabled();
    await expect(url).toBeDisabled();
    await expect(page.getByText("Page uses HTTP", { exact: true })).toHaveCount(advisor ? 1 : 0);
    await expect(page.getByText("Selector Advisor", { exact: true })).toHaveCount(advisor ? 1 : 0);
    // Wait for the green checkout button in a real frame, not the initial blank canvas.
    await expect.poll(() => canvas.evaluate((element, [x, y]) => {
      const [red, green] = element.getContext("2d").getImageData(x - 150, y, 1, 1).data;
      return green - red;
    }, target.checkout)).toBeGreaterThan(20);
    await page.mouse.click(...await point(target.express));
    const selector = button("Highlight step 2: #express-delivery");
    await expect(selector).toBeVisible();
    await page.mouse.click(...await point(target.checkout));
    await expect(button("Highlight step 3: #checkout")).toBeVisible();

    const highlight = page.locator("[data-inspection-box]").first();
    await selector.hover();
    await expect(highlight).toBeVisible();
    await selector.click();
    await expect(button("Inspect")).toHaveAttribute("aria-pressed", "true");
    await page.mouse.move(1, 1);
    await expect(page.getByText("1 match", { exact: true })).toBeVisible();
    await expect(highlight).toBeVisible();
    const [x, y] = await point(target.express);
    const box = await highlight.boundingBox();
    expect(Math.abs(box.x + box.width / 2 - x)).toBeLessThan(5);
    expect(Math.abs(box.y + box.height / 2 - y)).toBeLessThan(5);
    if (output) await page.screenshot({ path: join(output, "recorder-step.png"), animations: "disabled" });

    await page.mouse.click(...await point(target.standard));
    await expect(page.getByText("#standard-delivery", { exact: true })).toBeVisible();
    const start = await point(target.start), end = await point(target.end);
    await page.mouse.move(...start);
    await page.mouse.down();
    await page.mouse.move(...end, { steps: 10 });
    await page.mouse.up();
    await expect(button("Copy text")).toBeVisible();
    await expect(page.getByText(target.selected, { exact: true })).toBeVisible();
    await expect(page.locator("[data-inspection-text]")).toHaveCount(target.lineCount);
    await expect(steps).toHaveCount(3);
    if (output) await page.screenshot({ path: join(output, "recorder-text.png"), animations: "disabled" });
    await page.keyboard.press("Escape");
    await expect(button("Interact")).toHaveAttribute("aria-pressed", "true");
    await expect(highlight).toBeHidden();

    // Keyboard preview and ambiguous edits must never act on the checkout.
    await selector.focus();
    await selector.press("Enter");
    await expect(selector).toHaveAttribute("aria-pressed", "true");
    await steps.nth(1).getByRole("button", { name: "Edit step" }).click();
    const draft = page.getByLabel("Step selector", { exact: true });
    await draft.fill("button[");
    await expect(page.getByText("Invalid CSS selector")).toBeVisible();
    await draft.fill("#missing");
    await expect(page.getByText("No match on this page")).toBeVisible();
    await draft.fill("section button");
    await expect(page.getByText("2 matches · refine the selector")).toBeVisible();
    await expect(page.locator("[data-inspection-box]")).toHaveCount(2);
    const advice = page.getByRole("complementary", { name: "Selector advice" });
    if (advisor) {
      await expect(advice).toContainText("matches several elements");
      await expect(button("Try in editor")).toHaveCount(0);
      await draft.fill("section button:nth-of-type(2)");
      await expect(advice).toContainText("depends on position");
      await expect(advice).toContainText('[data-qa="express"]');
      await expect(draft).toHaveValue("section button:nth-of-type(2)");
      if (output) await page.screenshot({ path: join(output, "selector-advisor.png"), fullPage: true, animations: "disabled" });
      await button("Try in editor").click();
      await expect(draft).toHaveValue('[data-qa="express"]');
      await expect(page.getByText("1 match", { exact: true })).toBeVisible();
      await expect(advice).toHaveCount(0);
      await expect(highlight).toBeVisible();
    } else {
      await expect(advice).toHaveCount(0);
    }
    if (output) await page.screenshot({ path: join(output, "recorder-multiple.png"), animations: "disabled" });
    await page.mouse.click(...await point(target.standard));
    await button("Use selector").click();
    await expect(draft).toHaveValue("#standard-delivery");
    await button("Cancel").click();
    await expect(selector).toBeVisible();
    await expect(steps).toHaveCount(3);
    await button("Interact").click();
    await page.mouse.click(...await point(target.standard));
    await expect(button("Highlight step 4: #standard-delivery")).toBeVisible();
    if (advisor) {
      await page.mouse.click(...await point(target.standard));
      await expect(steps.nth(4)).toContainText("Possible repeat click");
      await expect(page.getByText("No browser assertion")).toHaveCount(0);
      await button("2 to review").click();
      await expect(page.locator('[data-step-review="http"]')).toBeFocused();
      if (output) await page.screenshot({ path: join(output, "recorder-checks.png"), animations: "disabled" });
    }
    await page.setViewportSize(mobile);
    await button("Highlight step 4: #standard-delivery").click();
    await expect(highlight).toBeVisible();
    await fitsViewport();
    if (output) {
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
      await page.screenshot({ path: join(output, "recorder-mobile.png"), fullPage: true, animations: "disabled" });
    }
    await stopRecording.click();
    await expect(highlight).toBeHidden();
    await expect(button("Start over")).toBeVisible();
    await expect(stopRecording).toBeHidden();
    await expect(steps).toHaveCount(advisor ? 5 : 4);
    await expect(flowName).toBeEnabled();
    await expect(saveFlow).toBeDisabled();
    await fitsViewport();
    if (!advisor) {
      const express = steps.nth(1);
      await express.getByRole("button", { name: "Edit step" }).click();
      await expect(draft).toHaveValue("#express-delivery");
      await draft.fill('[data-qa="express"]');
      await express.getByRole("button", { name: "Save", exact: true }).click();
      await expect(express).toContainText('[data-qa="express"]');
      await expect(steps).toHaveCount(4);
      await flowName.fill("   ");
      await expect(saveFlow).toBeDisabled();
      await flowName.fill("Delivery options");
      await expect(saveFlow).toBeEnabled();
      if (output) await page.screenshot({ path: join(output, "recorder-review-mobile.png"), fullPage: true, animations: "disabled" });
      await button("Start over").click();
      await expect(button("Discard recording")).toBeVisible();
      await button("Cancel").click();
      await expect(flowName).toHaveValue("Delivery options");
      await expect(express).toContainText('[data-qa="express"]');
      await page.setViewportSize(desktop);
      await fitsViewport();
      if (output) await page.screenshot({ path: join(output, "recorder-review-desktop.png"), fullPage: true, animations: "disabled" });
      await button("Start over").click();
      await button("Discard recording").click();
      await expect(steps).toHaveCount(0);
      await expect(startRecording).toBeVisible();
      // The keyboard input sits over the recording. Light theme fields must not obscure the canvas.
      await page.evaluate(id => localStorage.setItem("testimprint:workspace-theme:" + id, "light"), meId);
      try {
        await page.reload();
        await page.getByRole("button", {name: /^Sample checkout/}).click();
        await expect(url).toHaveValue(origin + "/recorder-sample.html");
        await startRecording.click();
        await expect(steps).toHaveCount(1, { timeout: 20000 });
        const keyboard = page.getByLabel("Cloud browser keyboard input");
        await expect(page.locator(".workspace-shell")).toHaveClass(/light/);
        await expect(keyboard).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
        await keyboard.press("Shift+Tab");
        await expect(button("Inspect")).toBeFocused();
        await stopRecording.click();
      } finally {
        await page.evaluate(id => localStorage.removeItem("testimprint:workspace-theme:" + id), meId);
      }
    } else {
      await expect(steps.last()).toContainText("No browser assertion");
      await flowName.fill("Delivery review");
      await saveFlow.click();
      const review = page.getByRole("region", { name: "Add-on review" });
      await expect(review).toContainText("Possible repeat click");
      await expect(review).toContainText("Page uses HTTP");
      await expect(review).toContainText("Assertion Coach");
      await review.getByRole("button", { name: "Step 1", exact: true }).click();
      await expect(page.locator("#review-step-0")).toBeFocused();
      await page.setViewportSize({ width: 1400, height: 940 });
      await button("Draft assertion").click();
      await expect(button("Add to draft")).toBeDisabled();
      await page.getByLabel("Element that should be visible").fill("button[");
      await expect(review.getByRole("alert")).toBeVisible();
      await expect(button("Add to draft")).toBeDisabled();
      await page.getByLabel("Element that should be visible").fill("#total");
      if (output) await review.screenshot({ path: join(output, "step-review.png"), animations: "disabled" });
      await button("Add to draft").click();
      await expect(review).not.toContainText("Assertion Coach");
      await expect(page.getByLabel("Assertion type", { exact: true })).toHaveValue("visible");
      await expect(page.getByLabel("Selector", { exact: true }).last()).toHaveValue("#total");
      await button("Undo").click();
      await expect(review).toContainText("Assertion Coach");
      await button("Redo").click();
      await expect(review).not.toContainText("Assertion Coach");
      await button("Cancel").click();
      await page.reload();
      await expect(review).toContainText("Assertion Coach");
      await expect(review).toContainText("Possible repeat click");
    }
  } finally {
    await page.close();
    await new Promise(resolve => {
      fixture.close(resolve);
      fixture.closeAllConnections();
    });
  }
}
