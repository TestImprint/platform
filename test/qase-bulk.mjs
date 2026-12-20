import assert from "node:assert/strict";
import { importSelection, selectResults, updateSelection } from "../src/components/qase/bulk.ts";

const project = { code: "SHOP", workspaceId: "store", connectionUpdatedAt: "2026-01-01T00:00:00.000Z" };
const cases = Array.from({ length: 836 }, (_, index) => ({
  id: index + 1, title: "Case " + (index + 1), existing: false, steps: 2, priority: "medium",
}));
const ids = cases.map(row => row.id);
const signal = new AbortController().signal;
const noop = () => {};
const created = total => ({ sourceType: "qase", total, created: total, replaced: 0, skipped: 0, errors: [] });
const originalFetch = globalThis.fetch;

// Only the two local picker routes are simulated. Record the actual requests so
// assertions on writes cannot be swallowed by the importer's error handling.
const reads = [];
const writes = [];
let list = ({ offset, limit }) => ({ total: cases.length, offset, limit, cases: cases.slice(offset, offset + limit) });
let save = body => Response.json(created(body.caseIds.length));
globalThis.fetch = async (input, init) => {
  const url = new URL(input, "http://localhost");
  if (url.pathname === "/api/qase/cases") {
    const query = Object.fromEntries(url.searchParams);
    const page = { ...query, offset: Number(query.offset), limit: Number(query.limit) };
    reads.push(page);
    return Response.json(list(page));
  }
  if (input === "/api/qase/import" && init.method === "POST") {
    const body = JSON.parse(init.body);
    writes.push(body);
    return save(body);
  }
  throw new Error("Unexpected request " + input);
};

try {
  const progress = [];
  const { next: all, skipped } = await selectResults(project, "", 836, new Map(), false, signal, p => progress.push(p));
  assert.equal(skipped, 0);
  assert.deepEqual([...all.keys()], ids);
  const pages = Array.from({ length: 9 }, (_, index) => ({ search: "", offset: index * 100, limit: 100 }));
  assert.deepEqual(reads, pages.map(page => ({ ...project, ...page })));
  const complete = await importSelection(project, all, false, signal, p => progress.push(p));
  assert.deepEqual(complete, { summary: created(836), remaining: new Map(), problem: "" });
  assert.deepEqual(writes, pages.map(page => ({
    ...project, page, caseIds: ids.slice(page.offset, page.offset + 100), replaceMatching: false,
  })));
  assert.deepEqual(progress, ["select", "import"].flatMap(kind =>
    [100, 200, 300, 400, 500, 600, 700, 800, 836].map(done => ({ kind, done, total: 836 }))));

  // Preserve selections outside the search, but drop a selected match that
  // another user has since imported. Opting into replacement includes it once.
  const previous = { search: "", offset: 20, limit: 20 };
  const prior = updateSelection(new Map(), cases.slice(20, 22), previous, true, false);
  const matches = [{ ...cases[21], existing: true }, cases[22]];
  const search = "refund & return";
  list = ({ offset, limit }) => ({ offset, limit, total: 2, cases: matches });
  const filtered = await selectResults(project, search, 2, prior, false, signal, noop);
  assert.equal(filtered.skipped, 1);
  assert.deepEqual([...filtered.next.keys()], [21, 23]);
  const replace = await selectResults(project, search, 2, prior, true, signal, noop);
  assert.equal(replace.skipped, 0);
  assert.deepEqual([...replace.next.keys()], [21, 22, 23]);
  assert.deepEqual([...prior.keys()], [21, 22]);
  writes.length = 0;
  save = ({ caseIds }) => Response.json(caseIds.includes(22) ? { ...created(2), created: 1, replaced: 1 } : created(1));
  const replaced = await importSelection(project, replace.next, true, signal, noop);
  assert.deepEqual(replaced.summary, { ...created(3), created: 2, replaced: 1 });
  assert.deepEqual(writes, [
    { ...project, page: previous, caseIds: [21], replaceMatching: true },
    { ...project, page: { search, offset: 0, limit: 100 }, caseIds: [22, 23], replaceMatching: true },
  ]);

  // A short, inconsistent or cancelled scan must leave the caller's map intact.
  const original = structuredClone(prior);
  for (const invalid of [{ cases: [] }, { cases: [cases[0]] }, { cases: cases.slice(100, 102) }, { total: 102 }, { offset: 99 }]) {
    list = ({ offset, limit }) => ({
      offset, limit, total: 101, cases: cases.slice(offset, Math.min(offset + limit, 101)), ...(offset && invalid),
    });
    await assert.rejects(selectResults(project, "", 101, prior, false, signal, noop), /results changed/);
    assert.deepEqual(prior, original);
  }
  const cancel = new AbortController();
  reads.length = 0;
  await assert.rejects(selectResults(project, "", 101, prior, false, cancel.signal, () => cancel.abort()), { name: "AbortError" });
  assert.equal(reads.length, 1);
  assert.deepEqual(prior, original);

  // Stop during the first POST, accounting for its committed rows before exiting.
  const stop = new AbortController();
  writes.length = 0;
  save = ({ caseIds }) => {
    stop.abort();
    return Response.json(created(caseIds.length));
  };
  const stopped = await importSelection(project, all, false, stop.signal, noop);
  assert.equal(writes.length, 1);
  assert.equal(stopped.summary.created, 100);
  assert.deepEqual([...stopped.remaining.keys()], ids.slice(100));

  writes.length = 0;
  save = ({ page, caseIds }) => page.offset === 100
    ? Response.json({ error: "Refresh your selection" }, { status: 409 })
    : Response.json(created(caseIds.length));
  const rejected = await importSelection(project, all, false, signal, noop);
  assert.equal(rejected.problem, "Refresh your selection");
  assert.equal(writes.length, 2);
  assert.deepEqual([...rejected.remaining.keys()], ids.slice(100));

  // In the second batch one duplicate was skipped and two rows failed.
  // Only failures and subsequent unattempted batches belong in the retry.
  writes.length = 0;
  save = ({ page, caseIds }) => Response.json(page.offset === 100 ? {
    ...created(100), created: 97, skipped: 3,
    errors: [1, 97].map(index => ({ index, title: "SHOP-" + caseIds[index], message: "Could not save" })),
  } : created(caseIds.length));
  const partial = await importSelection(project, all, false, signal, noop);
  assert.equal(writes.length, 2);
  assert.match(partial.problem, /SHOP-102.*Could not save/);
  assert.equal(partial.summary.created, 197);
  assert.equal(partial.summary.skipped, 1);
  const retryIds = [102, 198, ...ids.slice(200)];
  assert.deepEqual([...partial.remaining.keys()], retryIds);
  assert.deepEqual([...all.keys()], ids);
  writes.length = 0;
  save = body => Response.json(created(body.caseIds.length));
  const retried = await importSelection(project, partial.remaining, false, signal, noop);
  assert.deepEqual(writes.flatMap(body => body.caseIds), retryIds);
  assert.equal(retried.remaining.size, 0);
  assert.deepEqual(retried.summary, created(retryIds.length));
  console.log("Qase bulk selection, nine-batch import, cancellation and retry passed.");
} finally {
  globalThis.fetch = originalFetch;
}
