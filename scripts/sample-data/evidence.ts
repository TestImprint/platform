import { chromium } from "playwright";
import pixelmatch from "pixelmatch";
import { PNG } from "pngjs";
import { writeStepDiff, writeStepScreenshot } from "../../src/server/screenshot-storage";
import type { SampleContext } from "./types";

export async function createSampleEvidence(workspaceId: string, id: SampleContext["id"]): Promise<NonNullable<SampleContext["artifacts"]>> {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
    const render = (changed = false, mobile = false) => `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>*{box-sizing:border-box}body{margin:0;background:#f4f5f3;color:#233a32;font:15px system-ui,sans-serif}header{padding:24px 6%;background:#163d32;color:#fff;display:flex;justify-content:space-between}main{max-width:1100px;margin:35px auto;padding:0 24px}h1{font-size:32px;margin:8px 0}small{letter-spacing:2px;font-size:11px;color:#65786e}.grid{display:grid;grid-template-columns:${mobile ? "1fr" : "1.45fr 1fr"};gap:24px;margin-top:25px}.panel{background:white;border:1px solid #dae3db;border-radius:16px;padding:24px}.item{display:flex;gap:20px;align-items:center;padding:15px 0;border-bottom:1px solid #e8ede9}.art{width:65px;height:65px;border-radius:14px;background:#d9e8dc;display:grid;place-items:center;font-size:34px}.muted{color:#7b8980;font-size:13px}.row{display:flex;justify-content:space-between;margin:17px 0}.button{background:${changed ? "#c57431" : "#236650"};color:#fff;padding:17px;text-align:center;border-radius:9px;font-weight:600}.badge{background:#edf5ee;padding:10px;border-radius:8px;color:#3b7056}.sample{position:fixed;bottom:0;width:100%;padding:12px;text-align:center;background:#f8e5af;color:#6a5524;font:12px system-ui}b{font-weight:650}</style></head><body><header><b>FIELDNOTES / SUPPLY</b><span>Cart · 2 items</span></header><main><small>CHECKOUT / ORDER REVIEW</small><h1>Your next adventure starts here.</h1><p class="muted">Review your order and choose your delivery.</p><div class="grid"><section class="panel"><h3>Order items</h3><div class="item"><div class="art">◒</div><div><b>Trail daypack</b><p class="muted">Forest · 18 L · Qty 1</p></div><b style="margin-left:auto">$89</b></div><div class="item"><div class="art">◡</div><div><b>Insulated bottle</b><p class="muted">Sand · 750 ml · Qty 1</p></div><b style="margin-left:auto">$32</b></div><h3>Delivery</h3><div class="badge">✓ Standard shipping · arrives in 3–5 days</div></section><section class="panel"><h3>Order summary</h3><div class="row"><span>Subtotal</span><b>$121.00</b></div><div class="row"><span>Shipping</span><span>Free</span></div><div class="row"><span>Tax</span><span>$9.68</span></div><hr style="border:0;border-top:1px solid #e1e9e2"><div class="row"><b>Total</b><b>$130.68</b></div><div class="button">${changed ? "Pay & finish" : "Place order"}</div><p class="muted" style="text-align:center">Secure checkout · Test payment details only</p></section></div></main><div class="sample">SAMPLE EVIDENCE · Synthetic storefront fixture · No real customer, payment, or test execution</div></body></html>`;
    await page.setContent(render());
    const approved = await page.screenshot();
    await page.setContent(render(true));
    const pending = await page.screenshot();
    const a = PNG.sync.read(approved), b = PNG.sync.read(pending), diff = new PNG({ width: a.width, height: a.height });
    const visualPixels = pixelmatch(a.data, b.data, diff.data, a.width, a.height, { threshold: 0.1 });
    const visualPercent = visualPixels / (a.width * a.height) * 100;
    const visualApproved = await writeStepScreenshot(workspaceId, id("run:visualApproved"), 5, approved);
    const visualPending = await writeStepScreenshot(workspaceId, id("run:visualPending"), 5, pending);
    const visualDiff = await writeStepDiff(workspaceId, id("run:visualPending"), 5, PNG.sync.write(diff));
    const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, locale: "en-US", timezoneId: "America/New_York" });
    await phone.setContent(render(false, true));
    const mobile = await writeStepScreenshot(workspaceId, id("run:checkoutFailed"), 4, await phone.screenshot());
    return { visualApproved: visualApproved.relPath, visualPending: visualPending.relPath, visualDiff: visualDiff.relPath, checkout: visualApproved.relPath, login: visualApproved.relPath, mobile: mobile.relPath, visualPixels, visualPercent };
  } finally { await browser.close(); }
}
