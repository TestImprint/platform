import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { withHostedAuth } from "./fixtures/hosted-auth-fixture.mjs";

const origin = "https://sbom.example.test";
const endpoint = "/api/quality/security-sboms";
const privateName = "private-dependency-fixture";
const privateVersion = "2.3.4";
const privatePurl = `pkg:npm/%40team/${privateName}@${privateVersion}`;
const firstPurl = "pkg:npm/public-fixture@1.2.3";

const bom = { bomFormat: "CycloneDX", specVersion: "1.6", version: 1,
  metadata: { component: { type: "application", name: "private-application-fixture" } },
  components: [
    { type: "library", "bom-ref": "first", name: "public-fixture", version: "1.2.3", purl: firstPurl },
    { type: "library", "bom-ref": "private", group: "@team", name: privateName,
      version: privateVersion, purl: privatePurl },
    { type: "library", "bom-ref": "python", name: "python-fixture", version: "3.1.0",
      purl: "pkg:pypi/python-fixture@3.1.0" },
    { type: "library", "bom-ref": "ambiguous", name: "unversioned-fixture", purl: "pkg:npm/unversioned-fixture" },
  ] };

await withHostedAuth("test", async ({ prisma }) => {
  Object.assign(process.env, { PUBLIC_APP_URL: origin, RUN_QUEUE_WORKER_DISABLED: "1",
    HEALTH_TICK_DISABLED: "1", SECURITY_SCAN_SCHEDULER_DISABLED: "1" });
  const { app } = await import("../src/server/app.ts");
  const { createSessionToken } = await import("../src/server/auth.ts");
  const { decryptSecret, encryptSecret } = await import("../src/server/secret-crypto.ts");
  const { hashOpaqueToken } = await import("../src/server/connector-auth.ts");
  const { readReleaseSecurity } = await import("../src/server/release-security.ts");
  async function account(name, role = "owner", existingWorkspaceId) {
    const user = await prisma.user.create({ data: { email: name + "@example.test", emailVerified: new Date(),
      password: "unused", workspace: name } });
    const workspaceId = existingWorkspaceId ?? (await prisma.workspace.create({ data: {
      name, slug: name, ownerId: user.id,
    } })).id;
    await prisma.workspaceMember.create({ data: { workspaceId, userId: user.id, role } });
    return { userId: user.id, workspaceId, token: await createSessionToken(user.id, workspaceId) };
  }
  const owner = await account("sbom-owner");
  const foreign = await account("sbom-foreign");
  const viewer = await account("sbom-viewer", "viewer", owner.workspaceId);
  const writer = { token: "qvk_sbom_test_writer" };
  await prisma.apiKey.create({ data: { name: "SBOM CI", userId: owner.userId,
    workspaceId: owner.workspaceId, tokenHash: hashOpaqueToken(writer.token),
    prefix: writer.token.slice(0, 10), scopes: '["write"]' } });

  async function request(path, { actor = owner, method = "GET", body, status = 200, header = {} } = {}) {
    const response = await app.request(origin + path, { method,
      headers: { "Content-Type": "application/json", Origin: origin,
        ...(actor && { Authorization: "Bearer " + actor.token }), ...header },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    assert.equal(response.status, status, `${method} ${path}: ${response.status}`);
    assert.match(response.headers.get("Cache-Control") ?? "", /no-store/);
    return response.json();
  }
  const upload = (name = "Dependency inventory", report = bom, actor = owner) =>
    request(endpoint, { actor, method: "POST", status: 201, body: { name,
      commitSha: "ABCDEF0123456789", report } });

  await request(endpoint, { actor: null, status: 401 });
  await request(endpoint, { actor: viewer, method: "POST", body: { name: "Blocked", report: bom }, status: 403 });
  for (const report of [null, {}, { ...bom, specVersion: "1.5" }, { ...bom, components: [bom.components[0], bom.components[0]] }]) {
    await request(endpoint, { method: "POST", body: { name: "Invalid", report }, status: 400 });
  }
  const created = await upload();
  assert.equal(created.status, "reported");
  assert.equal(created.format, "cyclonedx-json");
  assert.equal(created.specVersion, "1.6");
  assert.equal(created.total, 4);
  assert.equal(created.npmEligible, 2);
  assert.equal(created.commitSha, "abcdef0123456789");
  assert.equal(created.components.length, 4);
  assert.deepEqual(created.components.map(component => component.advisoryAvailable), [true, true, false, false]);
  assert(created.components.every((component, index) => component.id === `Component ${index + 1}`));
  assert(!JSON.stringify(created).includes(privateName));
  assert(!JSON.stringify(created).includes(privateVersion));
  assert(!JSON.stringify(created).includes(privatePurl));
  assert(!JSON.stringify(created).includes("private-application-fixture"));
  assert.equal((await request(endpoint, { actor: viewer })).sboms.length, 1);
  const list = await request(endpoint);
  assert.equal(list.sboms[0].id, created.id);
  assert.equal(list.sboms[0].components, undefined);
  assert.equal((await request(endpoint, { actor: foreign })).sboms.length, 0);
  assert.equal((await request(endpoint + "/" + created.id, { actor: foreign, status: 404 })).error, "SBOM inventory not found.");
  assert.equal((await request(endpoint + "/" + created.id)).total, 4);

  const stored = await prisma.labRecord.findUniqueOrThrow({ where: { id: created.id } });
  assert.equal(stored.kind, "security-sbom");
  assert.equal(stored.status, "reported");
  assert.equal(await prisma.labRecord.count({ where: { workspaceId: owner.workspaceId, kind: "security-report" } }), 0);
  assert(!stored.data.includes(privateName) && !stored.data.includes(privateVersion) && !stored.data.includes(privatePurl));
  assert(!stored.data.includes("private-application-fixture"));
  assert.match(stored.data, /encryptedCoordinates/);
  const injected = JSON.parse(stored.data);
  injected.components[0].rawPurl = "private-field-must-not-leak";
  injected.debug = "private-top-level-must-not-leak";
  await prisma.labRecord.update({ where: { id: created.id }, data: { data: JSON.stringify(injected) } });
  const projected = await request(endpoint + "/" + created.id);
  assert(!JSON.stringify(projected).includes("private-field-must-not-leak"));
  assert(!JSON.stringify(projected).includes("private-top-level-must-not-leak"));
  await prisma.labRecord.update({ where: { id: created.id }, data: { data: stored.data } });
  const release = await prisma.release.create({ data: { workspaceId: owner.workspaceId,
    userId: owner.userId, name: "SBOM cannot satisfy gate", securityCommitSha: created.commitSha,
    securityReportId: created.id } });
  assert.equal((await readReleaseSecurity(release)).status, "missing");

  const preflight = id => endpoint + "/" + created.id + "/components/" + id;
  await request(preflight(0), { actor: viewer, status: 403 });
  await request(preflight(0), { actor: foreign, status: 404 });
  await request(preflight(0), { actor: { token: writer.token }, status: 403 });
  await request(preflight("01"), { status: 400 });
  assert.deepEqual(await request(preflight(1)), { status: "available", index: 1,
    name: "@team/" + privateName, version: privateVersion });
  assert.deepEqual(await request(preflight(2)), { status: "unsupported", index: 2 });
  const authKey = process.env.AUTH_SECRET;
  const data = JSON.parse(stored.data);
  const { coordinates } = JSON.parse(decryptSecret(data.encryptedCoordinates));
  const legacyDigest = createHmac("sha256", authKey).update(JSON.stringify(["security-sbom-coordinates-v1",
    owner.workspaceId, data.format, data.specVersion, data.total, data.npmEligible,
    data.ecosystems, data.components])).digest("hex");
  const legacy = { ...data, encryptedCoordinates: encryptSecret(JSON.stringify({
    workspaceId: owner.workspaceId, inventoryDigest: legacyDigest, coordinates,
  })) };
  await prisma.labRecord.update({ where: { id: created.id }, data: { data: JSON.stringify(legacy) } });
  assert.equal((await request(preflight(1))).name, "@team/" + privateName);
  try {
    process.env.AUTH_SECRET = "different-hosted-auth-test-secret-after-rotation";
    const actor = { token: await createSessionToken(owner.userId, owner.workspaceId) };
    // The original key is required to verify a legacy envelope.
    await request(preflight(1), { actor, status: 503 });
    await prisma.labRecord.update({ where: { id: created.id }, data: { data: stored.data } });
    assert.equal((await request(preflight(1), { actor })).name, "@team/" + privateName);
  } finally { process.env.AUTH_SECRET = authKey; }
  const swappedBom = { ...bom, components: [...bom.components] };
  swappedBom.components[1] = { ...bom.components[1], name: "other-private-fixture",
    version: "9.9.9", purl: "pkg:npm/%40team/other-private-fixture@9.9.9" };
  const swapInventory = await upload("Separate inventory", swappedBom);
  const swapRow = await prisma.labRecord.findUniqueOrThrow({ where: { id: swapInventory.id } });
  const swappedData = { ...JSON.parse(stored.data),
    encryptedCoordinates: JSON.parse(swapRow.data).encryptedCoordinates };
  await prisma.labRecord.update({ where: { id: created.id }, data: { data: JSON.stringify(swappedData) } });
  await request(preflight(1), { status: 503 });
  await prisma.labRecord.update({ where: { id: created.id }, data: { data: stored.data } });

  const originalFetch = globalThis.fetch;
  const calls = [];
  let mode = "available";
  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), "https://api.osv.dev/v1/query");
    calls.push({ url: String(url), init });
    if (mode === "down") throw new Error("sensitive-upstream-error");
    if (mode === "rate") return new Response("private-upstream-text", { status: 429 });
    if (mode === "large") return new Response("X".repeat(1024 * 1024 + 1), {
      headers: { "Content-Type": "application/json" } });
    if (mode === "malformed") return Response.json({ vulns: [{ id: "https://private.example.test" }] });
    if (mode === "error") return Response.json({ error: "temporarily unavailable" });
    if (mode === "unexpected") return Response.json({ results: [] });
    if (mode === "partial") return Response.json({ vulns: [], next_page_token: "more" });
    if (mode === "empty") return Response.json({});
    return Response.json({ vulns: [{ id: "GHSA-2345-cfgh-789x", summary: "private vendor details" },
      { id: "CVE-2024-1234", details: "private source" }] });
  };
  try {
    const lookup = (index, authorized = true, actor = owner) => request(endpoint + "/" + created.id + "/advisories",
      { method: "POST", actor, body: { index, authorized } });
    await request(endpoint + "/" + created.id + "/advisories", { actor: viewer,
      method: "POST", body: { index: 0, authorized: true }, status: 403 });
    await request(endpoint + "/" + created.id + "/advisories", { actor: { token: writer.token },
      method: "POST", body: { index: 0, authorized: true }, status: 403 });
    await request(endpoint + "/" + created.id + "/advisories", { actor: foreign,
      method: "POST", body: { index: 0, authorized: true }, status: 404 });
    await request(endpoint + "/" + created.id + "/advisories", { method: "POST",
      body: { index: 0, authorized: false }, status: 400 });
    assert.equal((await lookup(2)).status, "unsupported");
    assert.equal(calls.length, 0);

    const found = await lookup(1);
    assert.equal(found.status, "available");
    assert.equal(found.source, "OSV");
    assert.equal(found.index, 1);
    assert.deepEqual(found.advisories.map(item => item.id), ["CVE-2024-1234", "GHSA-2345-cfgh-789x"]);
    assert.equal(found.advisories[0].url, "https://osv.dev/vulnerability/CVE-2024-1234");
    assert(!JSON.stringify(found).includes(privateName));
    assert(!JSON.stringify(found).includes("private vendor details"));
    assert.equal(calls.length, 1);
    assert.equal(JSON.parse(calls[0].init.body).package.purl, privatePurl);
    assert.equal(calls[0].init.redirect, "error");
    assert.equal(calls[0].init.method, "POST");
    assert.equal((await lookup(1)).fetchedAt, found.fetchedAt);
    assert.equal(calls.length, 1, "same workspace and purl use cached lookup");

    mode = "partial";
    const partial = await lookup(0);
    assert.equal(partial.status, "partial");
    assert.equal(partial.advisories.length, 0);
    assert.equal(calls.length, 2);
    const second = await upload("Foreign inventory", bom, foreign);
    assert.equal((await request(endpoint + "/" + second.id + "/advisories", { method: "POST",
      actor: foreign, body: { index: 0, authorized: true } })).status, "partial");
    assert.equal(calls.length, 3, "cache must be isolated by workspace");

    for (mode of ["error", "unexpected"]) {
      const inventory = await upload("Unexpected OSV response", { ...bom, components: [{
        type: "library", name: mode, version: "1.0.0", purl: "pkg:npm/" + mode + "@1.0.0",
      }] }, foreign);
      const result = await request(endpoint + "/" + inventory.id + "/advisories", { method: "POST",
        actor: foreign, body: { index: 0, authorized: true } });
      assert.equal(result.status, "unavailable");
      assert.doesNotMatch(result.message, /no known advisories/);
    }

    mode = "down";
    const downBom = { ...bom, components: [...bom.components, { type: "library", "bom-ref": "down",
      name: "down-fixture", version: "1.0.0", purl: "pkg:npm/down-fixture@1.0.0" }] };
    const downInventory = await upload("Down inventory", downBom);
    const downResult = await request(endpoint + "/" + downInventory.id + "/advisories", { method: "POST",
      body: { index: 4, authorized: true } });
    assert.equal(downResult.status, "unavailable");
    assert(!JSON.stringify(downResult).includes("sensitive-upstream-error"));

    mode = "malformed";
    const malformedBom = { ...bom, components: [...bom.components, { type: "library", "bom-ref": "malformed",
      name: "malformed-fixture", version: "1.0.0", purl: "pkg:npm/malformed-fixture@1.0.0" }] };
    const malformedInventory = await upload("Malformed inventory", malformedBom);
    assert.equal((await request(endpoint + "/" + malformedInventory.id + "/advisories", { method: "POST",
      body: { index: 4, authorized: true } })).status, "unavailable");

    mode = "rate";
    const rateBom = { ...bom, components: [...bom.components, { type: "library", "bom-ref": "rate",
      name: "rate-fixture", version: "1.0.0", purl: "pkg:npm/rate-fixture@1.0.0" }] };
    const rateInventory = await upload("Rate inventory", rateBom);
    assert.equal((await request(endpoint + "/" + rateInventory.id + "/advisories", { method: "POST",
      body: { index: 4, authorized: true } })).status, "rate_limited");

    mode = "empty";
    const emptyBom = { ...bom, components: [...bom.components, { type: "library", "bom-ref": "empty",
      name: "empty-fixture", version: "1.0.0", purl: "pkg:npm/empty-fixture@1.0.0" }] };
    const emptyInventory = await upload("Empty inventory", emptyBom);
    const completeEmpty = await request(endpoint + "/" + emptyInventory.id + "/advisories", { method: "POST",
      body: { index: 4, authorized: true } });
    assert.equal(completeEmpty.status, "available");
    assert.deepEqual(completeEmpty.advisories, []);
    assert.match(completeEmpty.message, /at lookup time/);

    mode = "large";
    const largeBom = { ...bom, components: [...bom.components, { type: "library", "bom-ref": "large",
      name: "large-fixture", version: "1.0.0", purl: "pkg:npm/large-fixture@1.0.0" }] };
    const largeInventory = await upload("Large response inventory", largeBom);
    assert.equal((await request(endpoint + "/" + largeInventory.id + "/advisories", { method: "POST",
      body: { index: 4, authorized: true } })).status, "unavailable");
    try {
      process.env.AUTH_SECRET = "different-hosted-auth-test-secret-after-rotation";
      const actor = { token: await createSessionToken(owner.userId, owner.workspaceId) };
      mode = "available";
      const rotated = await lookup(1, true, actor);
      assert.equal(rotated.status, "available");
      assert.deepEqual(rotated.advisories, found.advisories);
      assert.equal(JSON.parse(calls.at(-1).init.body).package.purl, privatePurl);
    } finally { process.env.AUTH_SECRET = authKey; }
    // A workspace limit is a moving window. A retry of the same component
    // must reach the provider as soon as that window reopens.
    const limited = await account("sbom-retry");
    const inventory = await upload("Retry timing", { ...bom, components: Array.from({ length: 9 }, (_, i) => ({
      type: "library", name: "retry-" + i, version: "1.0.0", purl: "pkg:npm/retry-" + i + "@1.0.0",
    })) }, limited);
    const checkComponent = index => request(endpoint + "/" + inventory.id + "/advisories", {
      method: "POST", actor: limited, body: { index, authorized: true },
    });
    const realNow = Date.now;
    let time = realNow();
    try {
      Date.now = () => time;
      const before = calls.length;
      for (let i = 0; i < 8; i++) assert.equal((await checkComponent(i)).status, "available");
      const blocked = await checkComponent(8);
      assert.equal(blocked.status, "rate_limited");
      assert.equal(blocked.retryAfterSeconds, 30);
      time += 29_000;
      assert.equal((await checkComponent(8)).retryAfterSeconds, 1);
      assert.equal(calls.length, before + 8);
      time += 1_000;
      assert.equal((await checkComponent(8)).status, "available");
      assert.equal(calls.length, before + 9);
    } finally { Date.now = realNow; }
    assert.equal((await prisma.labRecord.findUniqueOrThrow({ where: { id: created.id } })).data, stored.data,
      "advisory lookups must not mutate the saved SBOM snapshot");
  } finally { globalThis.fetch = originalFetch; }
});

console.log("SBOM API passed import privacy, hosted isolation, explicit identity and OSV consent, cache, partial and failure states.");
