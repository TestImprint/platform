const origin = "http://localhost:5173";
const workspace = process.env.TESTIMPRINT_WORKSPACE_ID;
const { TESTIMPRINT_EMAIL: email, TESTIMPRINT_PASSWORD: password } = process.env;
if (!workspace || !email || !password) throw new Error("Set TESTIMPRINT_WORKSPACE_ID, TESTIMPRINT_EMAIL and TESTIMPRINT_PASSWORD for the local account.");
let cookie;
async function api(route, body, method = body ? "POST" : "GET") {
  const result = await fetch(origin + "/api/" + route, {
    method, redirect: "error",
    headers: { "Content-Type": "application/json", Origin: origin, ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(body),
  });
  if (!result.ok) throw new Error(`${route} returned ${result.status}: ${(await result.text()).slice(0, 200)}`);
  if (!cookie) cookie = result.headers.get("set-cookie")?.split(";")[0];
  return result.json();
}
await api("auth/signin", { email, password });
const me = await api("auth/me");
if (me.activeWorkspace?.id !== workspace || me.hosted) throw new Error("Select the intended local workspace first.");
export { api, origin, workspace };
