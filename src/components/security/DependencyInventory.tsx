import { useState, type FormEvent } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { fetchJson } from "@/lib/fetch-json";

type Snapshot = {
  id: string;
  name: string;
  status: "reported";
  createdAt: string;
  commitSha: string | null;
  format: "cyclonedx-json";
  specVersion: string;
  total: number;
  npmEligible: number;
  ecosystems: Record<string, number>;
};
type Component = { index: number; id: string; ecosystem: string; advisoryAvailable: boolean };
type SnapshotDetail = Snapshot & { components: Component[] };
type Advisory = {
  source: "OSV";
  status: "available" | "partial" | "unavailable" | "unsupported" | "rate_limited";
  index: number;
  advisories: Array<{ id: string; url: string }>;
  fetchedAt?: string;
  message?: string;
  retryAfterSeconds?: number;
};
type Identity = { status: "available"; index: number; name: string; version: string } |
  { status: "unsupported"; index: number };

const endpoint = "/api/quality/security-sboms";
const maxBytes = 4 * 1024 * 1024;
const dateTime = (value: string) => new Date(value).toLocaleString();
const safeOsvUrl = (value: string) => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "osv.dev" && !url.username && !url.password &&
      url.pathname.startsWith("/vulnerability/") ? url.href : undefined;
  } catch { return undefined; }
};

function ImportInventory({ workspaceId, onSaved }: { workspaceId: string; onSaved: (id: string) => Promise<unknown> }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const file = fields.get("file");
    const name = String(fields.get("name") ?? "").trim();
    const commitSha = String(fields.get("sha") ?? "").trim();
    setPending(true);
    setError("");
    try {
      if (!(file instanceof File) || !file.name) throw new Error("Choose a CycloneDX JSON file.");
      if (file.size > maxBytes) throw new Error("SBOM files must be 4 MiB or smaller.");
      if (!name) throw new Error("Enter an inventory name.");
      if (commitSha && !/^[a-f0-9]{7,64}$/i.test(commitSha)) throw new Error("Enter a 7 to 64 character commit SHA.");
      let report: unknown;
      try { report = JSON.parse(await file.text()); }
      catch { throw new Error("The SBOM is not valid JSON."); }
      if (!report || typeof report !== "object" || Array.isArray(report) ||
          (report as { bomFormat?: unknown }).bomFormat !== "CycloneDX") {
        throw new Error("Choose a CycloneDX JSON SBOM.");
      }
      const body = JSON.stringify({ name, ...(commitSha && { commitSha }), report });
      if (new Blob([body]).size > maxBytes + 4096) throw new Error("The encoded upload exceeds the 4 MiB limit.");
      const saved = await fetchJson<Snapshot>(endpoint, {
        method: "POST", cache: "no-store",
        headers: { "Content-Type": "application/json", "X-Workspace": workspaceId }, body,
      });
      if (!saved.id || saved.status !== "reported") throw new Error("The SBOM import was not confirmed.");
      form.reset();
      await onSaved(saved.id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not import the SBOM.");
    } finally {
      setPending(false);
    }
  }

  return <form className="sc-panel sc-dep-import sc-pad" aria-label="Import dependency inventory" onSubmit={submit}>
    <span className="sc-kicker">Bring evidence into the workspace</span>
    <h3>Import a software bill of materials</h3>
    <p>Upload CycloneDX 1.6 or 1.7 JSON from your build. The inventory records components; it does not make a vulnerability or release decision.</p>
    <div className="sc-dep-links"><a className="sc-link" href="/testimprint-security-sbom.mjs" download>Download CI helper ↓</a>
      <Link className="sc-link" to="/docs/$slug" params={{ slug: "quality-lab" }} hash="dependency-inventories">CI setup guide →</Link></div>
    <fieldset disabled={pending}>
      <label>Inventory name
        <input className="sc-field" name="name" required maxLength={100} placeholder="Checkout main dependencies" />
      </label>
      <label>Commit SHA <small>(optional)</small>
        <input className="sc-field" name="sha" aria-label="Commit SHA" pattern="[0-9a-fA-F]{7,64}"
          title="Use 7 to 64 hexadecimal characters" placeholder="Exact CI commit" spellCheck={false} />
      </label>
      <label>SBOM file <small>· up to 4 MiB</small>
        <input className="sc-field" type="file" name="file" aria-label="SBOM file" required
          accept=".json,application/json" />
      </label>
      <p>Review package names and metadata before uploading. The original SBOM is discarded after a redacted summary is saved.</p>
      {error && <p role="alert" className="sc-dep-error">{error}</p>}
      <button className="sc-button sc-primary" type="submit">{pending ? "Importing…" : "Import inventory"}</button>
    </fieldset>
  </form>;
}

function AdvisoryPanel({ workspaceId, snapshotId, component, canLookup }: {
  workspaceId: string; snapshotId: string; component?: Component; canLookup: boolean;
}) {
  const [identity, setIdentity] = useState<Identity>();
  const [identityPending, setIdentityPending] = useState(false);
  const [authorized, setAuthorized] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<Advisory>();

  async function revealIdentity() {
    if (!component?.advisoryAvailable || !canLookup || identityPending) return;
    setIdentityPending(true);
    setError("");
    try {
      const revealed = await fetchJson<Identity>(`${endpoint}/${encodeURIComponent(snapshotId)}/components/${component.index}`, {
        cache: "no-store", headers: { "X-Workspace": workspaceId },
      });
      if (revealed.index !== component.index ||
          (revealed.status === "available" && (!revealed.name || !revealed.version))) {
        throw new Error("Package identity is unavailable.");
      }
      setIdentity(revealed);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Package identity is unavailable.");
    } finally { setIdentityPending(false); }
  }

  async function lookup() {
    if (!component?.advisoryAvailable || identity?.status !== "available" || !authorized || pending) return;
    setPending(true);
    setError("");
    setResult(undefined);
    try {
      const response = await fetchJson<Advisory>(`${endpoint}/${encodeURIComponent(snapshotId)}/advisories`, {
        method: "POST", cache: "no-store",
        headers: { "Content-Type": "application/json", "X-Workspace": workspaceId },
        body: JSON.stringify({ index: component.index, authorized: true }),
      });
      if (response.source !== "OSV" || response.index !== component.index || !Array.isArray(response.advisories)) {
        throw new Error("The advisory lookup returned an invalid result.");
      }
      setResult(response);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The advisory lookup is unavailable.");
    } finally {
      setPending(false);
    }
  }

  return <section className="sc-dep-advisories" aria-label="Package advisories">
    <div className="sc-between"><h4>Package advisories</h4><span className="sc-kicker">On demand</span></div>
    {!component && <p>Choose a component to review advisory availability.</p>}
    {component && !component.advisoryAvailable && <p>This component has no exact supported npm package and version for lookup.</p>}
    {component?.advisoryAvailable && !canLookup && <p>Execute runs permission is required to review package identity and check advisories.</p>}
    {component?.advisoryAvailable && canLookup && <>
      {!identity && <><p>Review the exact package identity before choosing whether to send it to OSV.</p>
        <button type="button" className="sc-button" disabled={identityPending} onClick={() => void revealIdentity()}>
          {identityPending ? "Loading identity…" : "Review package identity"}</button></>}
      {identity?.status === "unsupported" && <p>This package has no exact supported npm identity for lookup.</p>}
      {identity?.status === "available" && <><p>Check published advisories for <strong>{identity.name}@{identity.version}</strong>.</p>
      <label className="sc-dep-consent"><input type="checkbox" checked={authorized} disabled={pending}
        onChange={event => { setAuthorized(event.target.checked); setResult(undefined); setError(""); }} />
        <span>Send {identity.name}@{identity.version} to OSV for an advisory lookup.</span>
      </label>
      <button type="button" className="sc-button" disabled={!authorized || pending} onClick={() => void lookup()}>
        {pending ? "Checking OSV…" : "Check OSV"}
      </button></>}
    </>}
    {error && <p role="alert" className="sc-dep-error">{error}</p>}
    {result && <div role="status" className="sc-dep-advisory-result">
      <strong>{result.status === "available" ? "Lookup complete" : result.status === "partial" ? "Partial results" :
        result.status === "rate_limited" ? "Lookup rate limited" : result.status === "unsupported" ? "Package unsupported" : "Lookup unavailable"}</strong>
      {result.fetchedAt && <span> · {dateTime(result.fetchedAt)}</span>}
      {result.message && <p>{result.message}</p>}
      {result.retryAfterSeconds && <p>Try again in about {result.retryAfterSeconds} seconds.</p>}
      {result.status === "available" && !result.advisories.length && <p>OSV returned no advisories for this exact package and version.</p>}
      {!!result.advisories.length && <ul>{result.advisories.map(advisory => <li key={advisory.id}>
        {safeOsvUrl(advisory.url) ? <a className="sc-link" href={safeOsvUrl(advisory.url)} target="_blank" rel="noopener noreferrer">{advisory.id} ↗</a>
          : <span>{advisory.id}</span>}
      </li>)}</ul>}
      <p>OSV references are advisory data. They do not change this inventory or prove exploitability.</p>
    </div>}
  </section>;
}

function InventoryDetails({ workspaceId, id, canLookup }: { workspaceId: string; id: string; canLookup: boolean }) {
  const [selectedIndex, setSelectedIndex] = useState<number>();
  const [search, setSearch] = useState("");
  const detail = useQuery({
    queryKey: ["quality", "security-sbom", workspaceId, id],
    queryFn: ({ signal }) => fetchJson<SnapshotDetail>(`${endpoint}/${encodeURIComponent(id)}`, {
      signal, cache: "no-store", headers: { "X-Workspace": workspaceId },
    }),
    retry: false,
  });
  const snapshot = detail.data;
  const components = snapshot?.components ?? [];
  const selected = components.find(item => item.index === selectedIndex) ?? components.find(item => item.advisoryAvailable) ?? components[0];
  const visible = components.filter(item => item.id.toLowerCase().includes(search.trim().toLowerCase()) ||
    item.ecosystem.toLowerCase().includes(search.trim().toLowerCase())).slice(0, 100);
  return <div className="sc-dep-detail">
    {detail.isPending && <p className="sc-pad" role="status">Loading inventory…</p>}
    {detail.error && <p role="alert" className="sc-pad sc-dep-error">Could not load the inventory. <button className="sc-link" onClick={() => void detail.refetch()}>Retry</button></p>}
    {snapshot && <>
      <div className="sc-dep-summary sc-pad">
        <div className="sc-between"><div><span className="sc-kicker">CycloneDX {snapshot.specVersion}</span><h3>{snapshot.name}</h3></div>
          <span className="sc-status reported">Inventory only</span></div>
        <p>{dateTime(snapshot.createdAt)}{snapshot.commitSha && <> · Commit <code>{snapshot.commitSha.slice(0, 8)}</code></>}</p>
        <div className="sc-dep-metrics"><div><strong>{snapshot.total}</strong><span>components inventoried</span></div>
          <div><strong>{snapshot.npmEligible}</strong><span>eligible for npm advisory lookup</span></div></div>
        <div className="sc-dep-ecosystems" aria-label="Ecosystem counts">
          {Object.entries(snapshot.ecosystems).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([name, count]) =>
            <span key={name}>{name} <b>{count}</b></span>)}
        </div>
        <p>Inventory evidence does not verify vulnerability coverage or dependency graph completeness.</p>
      </div>
      <div className="sc-dep-browser">
        <section className="sc-dep-components" aria-label="Inventoried components">
          <div className="sc-dep-search sc-pad"><h4>Components</h4><input className="sc-field" type="search" aria-label="Filter components"
            placeholder="Filter by label or ecosystem" value={search} onChange={event => setSearch(event.target.value)} /></div>
          {!components.length && <p className="sc-pad">No components were listed in this SBOM.</p>}
          {!!components.length && !visible.length && <p className="sc-pad">No components match this filter.</p>}
          {!!visible.length && <ul>{visible.map(component => <li key={component.index}>
            <button type="button" aria-pressed={selected?.index === component.index} onClick={() => setSelectedIndex(component.index)}>
              <span><strong>{component.id}</strong><small>{component.ecosystem}</small></span>
              <span>{component.advisoryAvailable ? "OSV available" : "Inventory only"}</span>
            </button>
          </li>)}</ul>}
          {components.length > 100 && <p className="sc-pad">Showing the first 100 matching components. Narrow the filter to find another.</p>}
        </section>
        <AdvisoryPanel key={selected?.index ?? "none"} workspaceId={workspaceId} snapshotId={id} component={selected} canLookup={canLookup} />
      </div>
    </>}
  </div>;
}

export default function DependencyInventory({ workspaceId, canImport }: { workspaceId: string; canImport: boolean }) {
  const client = useQueryClient();
  const [selectedId, setSelectedId] = useState<string>();
  const list = useQuery({
    queryKey: ["quality", "security-sboms", workspaceId],
    queryFn: ({ signal }) => fetchJson<{ sboms: Snapshot[] }>(endpoint, {
      signal, cache: "no-store", headers: { "X-Workspace": workspaceId },
    }),
    refetchInterval: 30_000, retry: false,
  });
  const records = list.data?.sboms ?? [];
  const active = records.find(item => item.id === selectedId) ?? records[0];
  return <div className="sc-dependencies">
    <header className="sc-header"><div><h2>Dependency inventory</h2>
      <p>Review components captured at build time. Advisory lookups are optional and run for one exact npm package at a time.</p></div>
      <span className="sc-kicker">{records.length} snapshots</span></header>
    {list.isPending && <p role="status">Loading dependency inventories…</p>}
    {list.error && <p role="alert" className="sc-dep-error">Could not load inventories. <button className="sc-link" onClick={() => void list.refetch()}>Retry</button></p>}
    <div className="sc-dep-layout">
      <section className="sc-panel" aria-label="Dependency snapshots">
        <div className="sc-pad sc-between"><h3>Snapshots</h3><span className="sc-kicker">Inventory evidence</span></div>
        {!records.length && !list.isPending && !list.error && <p className="sc-pad">No SBOM has been imported for this workspace.</p>}
        {!!records.length && <ul className="sc-dep-snapshots">{records.map(item => <li key={item.id}>
          <button type="button" aria-pressed={active?.id === item.id} onClick={() => setSelectedId(item.id)}>
            <strong>{item.name}</strong><span>{item.total} components · {item.npmEligible} eligible · CycloneDX {item.specVersion}</span>
            <small>{dateTime(item.createdAt)}{item.commitSha && ` · ${item.commitSha.slice(0, 8)}`}</small>
          </button>
        </li>)}</ul>}
      </section>
      {canImport ? <ImportInventory workspaceId={workspaceId} onSaved={async id => {
        await client.invalidateQueries({ queryKey: ["quality", "security-sboms", workspaceId] });
        setSelectedId(id);
      }} /> : <aside className="sc-panel sc-pad sc-dep-readonly"><h3>Import permissions</h3>
        <p>A workspace member with Execute runs permission can import a CycloneDX inventory.</p></aside>}
    </div>
    {active && <section className="sc-panel" aria-label="Selected dependency inventory"><InventoryDetails key={active.id} workspaceId={workspaceId} id={active.id} canLookup={canImport} /></section>}
  </div>;
}
