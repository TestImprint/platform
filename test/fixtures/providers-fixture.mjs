// Preloaded only by the disposable integrations UI server. Never forward a
// request to a real provider, including on an unmatched API path.
if (process.env.TESTIMPRINT_PROVIDER_FIXTURE !== "1") throw new Error("The provider fixture requires an isolated test server.");

const cases = [
  "Guest checkout accepts a valid discount", "Saved cards require verification", "Receipt shows the order total",
  "Expired voucher shows an error", "Cart totals update on removal", "Store pickup shows available locations",
  "Out-of-stock items cannot be ordered", "Mobile checkout restores the cart", "Duplicate order is prevented",
  "Payment decline keeps the cart intact", "Invalid billing address is rejected", "Tax follows the shipping address",
  "Delivery estimate updates with region", "Account credit applies before payment", "Express delivery updates the total",
  "Zero-balance orders skip payment", "Returns link opens the return form", "Confirmation links to order history",
  "Gift message appears on the order", "Delivery schedule shows local times", "Refund appears in order history",
  ...Array.from({ length: 836 - 21 }, (_, index) => "Order confirmation for delivery zone " + (index + 1)),
].map((title, index) => ({
  id: index + 1, title, status: 0, priority: index % 3 + 1,
  description: null, preconditions: null, postconditions: null, tags: [],
  steps: [
    { position: 1, action: "Open the checkout page", expected_result: "The cart is ready for payment" },
    { position: 2, action: "Apply the discount", expected_result: "The total includes the discount" },
  ],
}));

const success = result => Response.json({ status: true, result });
globalThis.fetch = async (input, init) => {
  const req = new Request(input, init);
  const url = new URL(req.url);
  if (req.method === "POST" && url.href === "https://api.openai.com/v1/chat/completions" &&
      req.headers.get("Authorization") === "Bearer fixture-ai-secret") {
    const preview = {
      steps: [
        { instruction: "Open the order history.", expectedResult: "The order list appears." },
        { instruction: "Select the refunded order.", expectedResult: "The order status is Refunded." },
      ],
      warnings: [],
    };
    console.log("[fixture] Manual preview");
    return Response.json({ choices: [{ finish_reason: "stop", message: { role: "assistant", content: JSON.stringify(preview) } }] });
  }
  if (req.method === "GET" && url.href === "https://api.clickup.com/api/v2/list/901234567890" &&
      req.headers.get("Authorization") === "fixture-clickup-secret") {
    return Response.json({ id: "901234567890", name: "Checkout defects", statuses: [{ status: "To Do", type: "open" }] });
  }
  if (url.origin === "https://api.qase.io" && req.headers.get("Token") === "fixture-qase-secret") {
    if (req.method === "GET") {
      if (url.pathname === "/v1/project/SHOP") return success({ code: "SHOP", title: "Storefront" });
      // Legacy import fixture, kept out of the 836-case listing.
      if (url.pathname === "/v1/case/SHOP/846") return success({
        ...cases[0], id: 846, title: "Refunded orders show the updated payment status",
        steps: [
          { action: "Before Hooks", steps: [{ action: "beforeEach hook" }] },
          ...Array.from({ length: 17 }, () => ({ action: 'Expect "poll toBe"' })),
          { action: "After Hooks", steps: [{ action: "afterEach hook", steps: [
            { action: 'Expect "toBeHidden"' }, { action: 'Expect "toBeEmpty"' }, { action: 'Expect "toHaveCount"' },
          ] }] },
        ],
      });
      if (url.pathname === "/v1/case/SHOP") {
        const offset = Number(url.searchParams.get("offset"));
        const limit = Number(url.searchParams.get("limit"));
        const search = (url.searchParams.get("search") || "").toLowerCase();
        const matches = cases.filter(item => item.title.toLowerCase().includes(search));
        return success({ total: cases.length, filtered: matches.length, entities: matches.slice(offset, offset + limit) });
      }
      const item = cases.find(entry => url.pathname === "/v1/case/SHOP/" + entry.id);
      if (item) return success(item);
    }
    if (req.method === "POST" && ["/v1/result/SHOP/42", "/v1/result/SHOP/43"].includes(url.pathname)) {
      const body = await req.json();
      if (body.case_id === 1 && body.status === "passed" && Object.keys(body).length === 2) {
        console.log("[fixture] Qase delivery " + url.pathname);
        if (url.pathname.endsWith("/43")) return new Response(null, { status: 503 });
        return success({ case_id: 1, hash: "test-result" });
      }
    }
  }
  console.error("[fixture] Unexpected provider request");
  throw new Error("Unexpected provider request");
};
