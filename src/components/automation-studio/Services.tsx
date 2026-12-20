import { useState } from "react";
import type { ActiveWorkspace } from "@/lib/auth";
import { mockMethods, type Mock } from "@/lib/automation-studio";
import { fetchJson } from "@/lib/fetch-json";
import { can } from "@/lib/permissions";
import type { ContractDiff, ServiceRecord, ServicesOverview } from "@/lib/testing-services";
import { base, button, Field, Heading, input, Notice, panel, post, primary, split, useData, useTask } from "./ui";

export function Mocks({ workspace }: { workspace: ActiveWorkspace }) {
  const edit = can(workspace, "flows:write");
  const { busy, feedback, run } = useTask();
  const mocks = useData<Mock[]>(base + "/mocks");
  const [status, setStatus] = useState(200);
  const [result, setResult] = useState("");
  const empty = status === 204 || status === 205;
  return <div className={split}>
    <form className={panel} onSubmit={e => {
      e.preventDefault();
      const form = new FormData(e.currentTarget);
      void run(async () => {
        await post(base + "/mocks", {
          name: form.get("name"), method: form.get("method"), status, delay: Number(form.get("delay")), body: empty ? "" : form.get("body"),
        });
        await mocks.refetch();
        setResult("Mock created. Use its workspace URL for the next 24 hours.");
      });
    }}>
      <Heading>New mock response</Heading>
      <p>Use synthetic JSON. Call the URL with a workspace session or a run-scoped API key. No request is forwarded.</p>
      <fieldset className="space-y-3" disabled={!edit || busy}>
        <Field label="Name"><input className={input} name="name" required maxLength={100} placeholder="Payment declined" /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Method"><select className={input} name="method">{mockMethods.map(method => <option key={method}>{method}</option>)}</select></Field>
          <Field label="HTTP status"><input className={input} name="status" type="number" min={200} max={599} required value={status || ""} onChange={e => setStatus(Number(e.target.value))} /></Field>
        </div>
        <Field label="Delay (0–3,000 ms)"><input className={input} name="delay" type="number" defaultValue={0} min={0} max={3000} required /></Field>
        {!empty && <Field label="Response JSON"><textarea name="body" className={input + " font-mono"} rows={4} defaultValue={'{\n  "ok": true\n}'} maxLength={16384} required /></Field>}
        {edit ? <button className={primary}>Create mock</button> : <p>Requires Edit flows.</p>}
      </fieldset>
    </form>
    <div className={panel}>
      <Heading>Active endpoints</Heading>
      <Notice loading={mocks.isLoading} error={mocks.error} />
      {feedback}
      {result && <pre role="status" className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-white/5 p-3 text-xs text-slate-200">{result}</pre>}
      {!mocks.data?.length && !mocks.isLoading && <p>No active mocks. Endpoints expire automatically after 24 hours.</p>}
      {mocks.data?.map(mock => {
        const url = window.location.origin + base + "/reply/" + mock.id;
        return <article className="space-y-2 border-t border-white/10 pt-4" key={mock.id}>
          <p className="break-words font-medium text-white">{mock.name} · {mock.method} {mock.status} · {mock.delay} ms</p>
          <p className="text-xs">Expires {new Date(mock.expiresAt).toLocaleString()}</p>
          <input className={input + " font-mono text-xs"} readOnly aria-label={mock.name + " URL"} value={url} onFocus={e => e.target.select()} />
          <div className="flex flex-wrap gap-2">
            {can(workspace, "runs:execute") && <button disabled={busy} className={button} onClick={() => void run(async () => {
              setResult("");
              const start = performance.now();
              const response = await fetch(url, { method: mock.method, redirect: "error" });
              if (response.headers.get("X-TestImprint-Mock") !== mock.id) throw new Error("Mock unavailable. Check your access and refresh the list.");
              setResult(mock.name + " · HTTP " + response.status + " · " + Math.round(performance.now() - start) + " ms\n" + await response.text());
            })}>Test response</button>}
            {edit && <button className={button} disabled={busy} onClick={() => void run(async () => {
              await fetchJson(base + "/mocks/" + mock.id, { method: "DELETE" });
              setResult("Endpoint removed.");
              await mocks.refetch();
            })}>Remove</button>}
          </div>
        </article>;
      })}
    </div>
  </div>;
}

export function Contracts() {
  const [docs, setDocs] = useState(["", ""]);
  const [diff, setDiff] = useState<ContractDiff>();
  const { run, busy, feedback } = useTask();
  function update(i: number, text: string) {
    setDocs(previous => previous.map((doc, index) => index === i ? text : doc));
    setDiff(undefined);
  }
  return <fieldset disabled={busy} className={panel}>
    <Heading>Compare OpenAPI contracts</Heading>
    <p>Paste or upload OpenAPI 3.x JSON with local references. Limit 256 KiB and 100 operations each. This comparison saves neither document.</p>
    <div className="grid gap-4 md:grid-cols-2">
      {["Baseline", "Candidate"].map((label, i) => <div key={label} className="min-w-0 space-y-2">
        <Field label={label}><textarea className={input + " font-mono text-xs"} rows={8} value={docs[i]} onChange={e => update(i, e.target.value)} /></Field>
        <input type="file" aria-label={"Upload " + label} accept=".json" className={input} onChange={e => {
          const file = e.target.files?.[0];
          if (file) void run(async () => {
            update(i, "");
            if (file.size > 262144) throw new Error("Choose a contract up to 256 KiB.");
            update(i, await file.text());
          });
        }} />
      </div>)}
    </div>
    <button className={primary} disabled={!docs.every(doc => doc.trim())} onClick={() => void run(async () => {
      setDiff(undefined);
      let before, after;
      try { [before, after] = docs.map(text => JSON.parse(text)); }
      catch { throw new Error("Check the JSON syntax in both documents."); }
      setDiff(await post<ContractDiff>(base + "/contracts/compare", { before, after }));
    })}>Compare contracts</button>
    {feedback}
    {diff && <div className="space-y-2">
      <p role="status" className="text-slate-200">{diff.changes.length} changes · {diff.breaking} breaking · {diff.review} need review</p>
      {diff.changes.map((change, i) => <div key={i} className="break-words border-t border-white/10 py-2">
        <span className={change.severity === "breaking" ? "text-rose-300" : "text-cyan-300"}>{change.severity}</span> · <code>{change.path}</code> · {change.message}
      </div>)}
    </div>}
  </fieldset>;
}

const examples = {
  otp: { text: "Your test code is 123456", expected: "123456" },
  url: { text: "Verify at https://example.test/verify", expected: "https://example.test/verify" },
};
export function Inbox({ workspace }: { workspace: ActiveWorkspace }) {
  const services = useData<ServicesOverview>("/api/testing-services");
  const [id, select] = useState("");
  const [kind, setKind] = useState<"otp" | "url">("otp");
  const [message, notify] = useState("");
  const { run, busy, feedback } = useTask();
  const active = services.data?.inboxes.filter(row => row.status === "open" && !row.data.runId && (!row.expiresAt || Date.parse(row.expiresAt) > Date.now()));
  const messages = useData<{ messages: ServiceRecord[] }>("/api/testing-services/inboxes/" + id + "/messages", !!id);
  const operate = can(workspace, "runs:execute");
  return <div className={split}>
    <div className={panel}>
      <Heading>Test inbox</Heading>
      <p>Use synthetic messages only. No real email or SMS is sent, and links are never visited.</p>
      <Notice loading={services.isLoading} error={services.error} />
      <Field label="Open inbox"><select className={input} value={id} disabled={busy} onChange={e => { select(e.target.value); notify(""); }}>
        <option value="">Choose an inbox</option>
        {active?.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
      </select></Field>
      {can(workspace, "quality:manage") ? <form className="space-y-3" onSubmit={e => {
        e.preventDefault();
        const name = new FormData(e.currentTarget).get("name");
        void run(async () => {
          const result = await post<{ inbox: ServiceRecord }>("/api/testing-services/inboxes", { name, ttlMinutes: 60 });
          await services.refetch();
          select(result.inbox.id);
          notify("");
        });
      }}>
        <Field label="New inbox name"><input required maxLength={100} name="name" className={input} placeholder="Sign-up messages" /></Field>
        <button className={button} disabled={busy}>Open for one hour</button>
      </form> : <p>Creating an inbox requires Manage quality.</p>}
      {id && <><Heading>Recent deliveries</Heading>
        <Notice loading={messages.isLoading} error={messages.error} />
        <ul className="max-h-48 overflow-auto">{messages.data?.messages.map(row => <li key={row.id}>{row.name} · {new Date(row.createdAt).toLocaleString()}</li>)}</ul></>}
    </div>
    <form className={panel} onSubmit={e => {
      e.preventDefault();
      const data = new FormData(e.currentTarget);
      void run(async () => {
        notify("");
        const check = await post<{ matched: boolean; found: boolean }>(base + "/messages/check", {
          inboxId: id, kind, text: data.get("text"), expected: data.get("expected"), channel: data.get("channel"),
        });
        notify(check.matched ? "Passed · exact match" : check.found ? "Failed · unexpected value" : "Failed · value missing");
        await messages.refetch();
      });
    }}>
      <Heading>Simulate and verify</Heading>
      <fieldset disabled={busy || !id || !operate} className="space-y-3" onChange={() => notify("")}>
        <Field label="Channel"><select name="channel" className={input}><option value="email">Email</option><option value="sms">SMS</option></select></Field>
        <Field label="Check"><select className={input} value={kind} onChange={e => setKind(e.target.value as "otp" | "url")}>
          <option value="otp">First six-digit code</option><option value="url">First HTTPS link on a .test domain</option>
        </select></Field>
        <div key={kind} className="space-y-3">
          <Field label="Message"><textarea className={input} name="text" required rows={3} defaultValue={examples[kind].text} maxLength={8192} /></Field>
          <Field label="Expected value"><input className={input} name="expected" required defaultValue={examples[kind].expected} /></Field>
        </div>
        {operate ? <button className={primary}>Simulate delivery</button> : <p>Requires Execute runs.</p>}
      </fieldset>
      {feedback}
      {message && <p className="text-slate-200" role="status">{message}</p>}
    </form>
  </div>;
}
