// The isolated sync UI server never forwards a request outside this fixture.
if (process.env.TESTIMPRINT_SYNC_FIXTURE !== "1") throw new Error("This fixture requires an isolated sync server.");

const source = {
  suite: [{ id: 1, title: "Checkout", parent_id: null }],
  case: [
    { id: 1, title: "Apply promo code", suite_id: 1, priority: 1, status: 0, steps: [
      { action: "Enter a valid offer", expected_result: "Subtotal decreases" },
    ] },
    { id: 2, title: "Reserve inventory", suite_id: 1, priority: 2, status: 0 },
  ],
};
const success = result => Response.json({ status: true, result });
let rateLimited = true;
globalThis.fetch = async (input, init) => {
  const req = new Request(input, init);
  const url = new URL(req.url);
  if (url.origin === "https://api.qase.io" && req.headers.get("Token") === "fixture-token") {
    if (req.method === "GET" && url.pathname === "/v1/project/SHOP") return success({ code: "SHOP", title: "Storefront" });
    if (req.method === "GET" && url.pathname === "/v1/system_field") {
      return success([
        { slug: "status", options: [{ id: 0, slug: "active" }, { id: 1, slug: "draft" }] },
        { slug: "priority", options: [{ id: 1, slug: "high" }, { id: 2, slug: "medium" }] },
      ]);
    }
    const match = /^\/v1\/(case|suite)\/SHOP(?:\/(\d+))?$/.exec(url.pathname);
    if (match) {
      const list = source[match[1]];
      const entry = list.find(item => item.id === Number(match[2]));
      if (!match[2] && req.method === "GET") return success({ total: list.length, entities: list });
      if (entry && req.method === "GET") return success(entry);
      if ((!match[2] && req.method === "POST") || (entry && req.method === "PATCH")) {
        const item = entry || { id: list.length + 1 };
        Object.assign(item, await req.json());
        if (item.title === "Guest orders" && rateLimited) {
          rateLimited = false;
          return new Response(null, { status: 429 });
        }
        if (!entry) list.push(item);
        console.log("[fixture] " + req.method + " " + item.title);
        return success({ id: item.id });
      }
    }
  }
  console.error("[fixture] Unexpected provider request");
  throw new Error("Unexpected provider request");
};
