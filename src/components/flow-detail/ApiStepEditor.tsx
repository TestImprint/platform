import { useState } from "react";
import type { ApiRequestDefinition, ApiXmlAssertion, FlowStep } from "@/lib/runner/types";
import { importApiCollection, previewApiCollection, type ApiImportPreview } from "@/lib/api-import";
import { ApiRequestPicker } from "./ApiRequestPicker";

const inputClass = "min-w-0 w-full rounded-lg border border-white/10 bg-black/20 px-3 py-2 text-xs text-slate-200 outline-none focus:border-cyan-400";

function JsonField({ label, value, onChange }: { label: string; value: unknown; onChange: (value: unknown) => void }) {
  const [error, setError] = useState("");
  return <label className="grid gap-1 [overflow-wrap:anywhere] text-xs text-slate-400">{label}<textarea key={JSON.stringify(value)} defaultValue={value === undefined ? "" : JSON.stringify(value, null, 2)} rows={4} className={`${inputClass} font-mono`} onBlur={(event) => { try { onChange(event.target.value.trim() ? JSON.parse(event.target.value) : undefined); setError(""); } catch { setError("Enter valid JSON before saving."); } }} />{error && <span className="text-rose-300">{error}</span>}</label>;
}

export function ApiStepEditor({ api, onChange }: { api: ApiRequestDefinition; onChange: (api: ApiRequestDefinition) => void }) {
  const headers = Object.entries(api.headers ?? {});
  const xml = Boolean(api.assertions?.soapFault || api.assertions?.xml?.length || api.assertions?.namespaces ||
    api.body?.trimStart().startsWith("<") || headers.some(([name, value]) =>
      name.toLowerCase() === "soapaction" || (name.toLowerCase() === "content-type" && /xml/i.test(value))));
  return <div className="grid min-w-0 gap-4 rounded-xl border border-sky-400/20 bg-sky-400/[0.03] p-4">
    <div className="grid gap-2 sm:grid-cols-[110px_1fr]"><label className="grid gap-1 text-xs text-slate-400">Method<select aria-label="Method" className={inputClass} value={api.method} onChange={(event) => onChange({ ...api, method: event.target.value as ApiRequestDefinition["method"], ...(["GET", "HEAD"].includes(event.target.value) ? { body: undefined } : {}) })}>{["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"].map((method) => <option key={method}>{method}</option>)}</select></label><label className="grid gap-1 text-xs text-slate-400">Request URL<input className={`${inputClass} font-mono`} value={api.url} placeholder="{{API_BASE_URL}}/orders or /api/orders" onChange={(event) => onChange({ ...api, url: event.target.value })} /></label></div>
    <p className="text-[11px] text-slate-500">Use environment variables and captured values with {"{{NAME}}"}. Relative URLs use the run target. API requests can appear between browser steps.</p>
    <div className="grid gap-2"><p className="text-xs font-medium text-slate-300">Headers</p>{headers.map(([name, value], index) => <div key={index} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)_auto] gap-2"><input aria-label={`Header ${index + 1} name`} className={inputClass} value={name} onChange={(event) => onChange({ ...api, headers: Object.fromEntries(headers.map((entry, i) => i === index ? [event.target.value, entry[1]] : entry)) })} /><input aria-label={`Header ${index + 1} value`} className={inputClass} value={value} placeholder="{{API_TOKEN}}" onChange={(event) => onChange({ ...api, headers: { ...api.headers, [name]: event.target.value } })} /><button type="button" className="text-xs text-rose-300" onClick={() => onChange({ ...api, headers: Object.fromEntries(headers.filter((_, i) => i !== index)) })}>Remove</button></div>)}<button type="button" className="justify-self-start text-xs text-cyan-300" onClick={() => onChange({ ...api, headers: { ...api.headers, [`X-Header-${headers.length + 1}`]: "" } })}>+ Header</button></div>
    {!["GET", "HEAD"].includes(api.method) && <label className="grid gap-1 text-xs text-slate-400">Request body<textarea aria-label="Request body" className={`${inputClass} font-mono`} rows={xml ? 8 : 4} value={api.body || ""} placeholder={'{"email":"{{TEST_EMAIL}}"}'} onChange={(event) => onChange({ ...api, body: event.target.value })} /></label>}
    <div className="grid gap-3 sm:grid-cols-2"><label className="grid gap-1 text-xs text-slate-400">Expected status (comma separated)<input className={inputClass} value={api.assertions?.status === undefined ? "" : [api.assertions.status].flat().join(",")} placeholder="Any 2xx (default)" onChange={(event) => onChange({ ...api, assertions: { ...api.assertions, status: event.target.value.trim() ? event.target.value.split(",").map((value) => Number(value.trim())) : undefined } })} /></label><label className="grid gap-1 text-xs text-slate-400">Timeout (ms)<input className={inputClass} type="number" min={100} max={30000} value={api.timeoutMs ?? 15000} onChange={(event) => onChange({ ...api, timeoutMs: Number(event.target.value) })} /></label></div>
    <XmlChecks api={api} onChange={onChange} expanded={xml} />
    <JsonField label='JSON assertions · e.g. [{"path":"$.id","operator":"exists"}]' value={api.assertions?.json} onChange={(json) => onChange({ ...api, assertions: { ...api.assertions, json: json as NonNullable<ApiRequestDefinition["assertions"]>["json"] } })} />
    <details className="text-xs text-slate-400"><summary className="cursor-pointer">Response JSON Schema</summary><div className="mt-2"><JsonField label="Draft 7 schema · local references only" value={api.assertions?.schema} onChange={(schema) => onChange({ ...api, assertions: { ...api.assertions, schema: schema as Record<string, unknown> | undefined } })} /></div></details>
    <JsonField label='Capture values · e.g. [{"name":"orderId","path":"$.id","secret":false}]' value={api.captures} onChange={(captures) => onChange({ ...api, captures: captures as ApiRequestDefinition["captures"] })} />
    <p className="text-[11px] text-slate-500">Captures are redacted by default. Set secret:false for values safe to show. Private services require a private location. Cross-origin redirects and responses above 1MB are blocked.</p>
  </div>;
}

const addControl = "w-fit py-1 text-xs text-cyan-300 hover:underline disabled:text-slate-500";
const fieldLabel = "grid min-w-0 gap-1 text-xs text-slate-400";

function XmlChecks({ api, onChange, expanded }: {
  api: ApiRequestDefinition;
  onChange: (api: ApiRequestDefinition) => void;
  expanded: boolean;
}) {
  const assertions = api.assertions ?? {};
  const checks = assertions.xml ?? [];
  const namespaces = Object.entries(assertions.namespaces ?? {});
  const [prefixError, setPrefixError] = useState(false);
  function update(patch: ApiRequestDefinition["assertions"]) {
    onChange({ ...api, assertions: { ...assertions, ...patch } });
  }
  function updateCheck(index: number, check: ApiXmlAssertion) {
    update({ xml: checks.map((current, i) => i === index ? check : current) });
  }
  function setNamespaces(entries: [string, string][]) {
    const unique = new Set(entries.map(([prefix]) => prefix)).size === entries.length;
    setPrefixError(!unique);
    if (unique) update({ namespaces: entries.length ? Object.fromEntries(entries) : undefined });
  }
  return <details open={expanded} className="min-w-0 rounded-lg border border-sky-400/20 bg-black/15 p-3">
    <summary className="cursor-pointer text-xs font-medium text-sky-200">XML &amp; SOAP assertions</summary>
    <div className="mt-3 grid gap-3">
      <label className={fieldLabel}>SOAP Fault handling
        <select aria-label="SOAP Fault handling" className={inputClass} value={assertions.soapFault ?? ""} onChange={event =>
          update({ soapFault: (event.target.value || undefined) as typeof assertions.soapFault })}>
          <option value="">Auto · fail on detected faults</option>
          <option value="reject">Require SOAP without a fault</option>
          <option value="expect">Require a SOAP Fault</option>
        </select>
      </label>
      <p className="text-xs leading-5 text-slate-400">{assertions.soapFault === "expect"
        ? "Set Expected status separately to the fault response code, often 500."
        : "A SOAP Fault fails the step even when HTTP status is 200."} Use environment secrets for credentials.</p>

      <div className="grid min-w-0 gap-2 border-t border-white/10 pt-3">
        <h4 className="text-xs font-medium text-slate-200">XPath checks</h4>
        <p className="text-xs leading-5 text-slate-400">Use <code>//Order[1]/@id</code> or <code>//Status/text()</code>. Names match any namespace unless you map a prefix below.</p>
        {checks.map((check, index) => <div key={index} className="grid min-w-0 items-end gap-2 rounded-lg bg-white/[0.035] p-2 sm:grid-cols-[minmax(0,2fr)_minmax(6rem,1fr)_auto]">
          <label className={fieldLabel}>XPath {index + 1}
            <input className={inputClass + " font-mono"} value={check.path} placeholder="//Status" maxLength={512} spellCheck={false}
              onChange={event => updateCheck(index, { ...check, path: event.target.value })} />
          </label>
          <label className={fieldLabel}>Comparison
            <select aria-label={"XPath comparison " + (index + 1)} className={inputClass} value={check.operator} onChange={event => {
              const operator = event.target.value as ApiXmlAssertion["operator"];
              updateCheck(index, { path: check.path, operator, value: operator === "exists" ? undefined : check.value ?? "" });
            }}>
              <option value="exists">Exists</option><option value="equals">Equals</option><option value="contains">Contains</option>
            </select>
          </label>
          <button type="button" aria-label={"Remove XPath " + (index + 1)} className="justify-self-end py-2 text-xs text-rose-300 hover:underline"
            onClick={() => update({ xml: checks.length > 1 ? checks.filter((_, i) => i !== index) : undefined })}>Remove</button>
          {check.operator !== "exists" && <label className={fieldLabel + " sm:col-span-3"}>Expected text
            <input aria-label={"XPath expected text " + (index + 1)} className={inputClass} maxLength={8192} value={check.value ?? ""}
              placeholder="ready" onChange={event => updateCheck(index, { ...check, value: event.target.value })} />
          </label>}
        </div>)}
        <button type="button" className={addControl} disabled={checks.length >= 25}
          onClick={() => update({ xml: [...checks, { path: "", operator: "exists" }] })}>+ XPath assertion</button>
      </div>

      <div className="grid min-w-0 gap-2 border-t border-white/10 pt-2">
        {namespaces.map(([prefix, uri], index) => <div key={index} className="grid min-w-0 items-end gap-2 sm:grid-cols-[minmax(5rem,1fr)_minmax(0,2fr)_auto]">
          <label className={fieldLabel}>Prefix
            <input aria-label={"Namespace prefix " + (index + 1)} className={inputClass} maxLength={64} value={prefix} placeholder="ord"
              onChange={event => setNamespaces(namespaces.map((entry, i) => i === index ? [event.target.value, uri] : entry))} />
          </label>
          <label className={fieldLabel}>Namespace URI
            <input aria-label={"Namespace URI " + (index + 1)} className={inputClass} maxLength={2048} value={uri} placeholder="urn:orders"
              onChange={event => setNamespaces(namespaces.map((entry, i) => i === index ? [prefix, event.target.value] : entry))} />
          </label>
          <button type="button" aria-label={"Remove namespace " + (index + 1)} className="justify-self-end py-2 text-xs text-rose-300 hover:underline"
            onClick={() => setNamespaces(namespaces.filter((_, i) => i !== index))}>Remove</button>
        </div>)}
        {prefixError && <p role="alert" className="text-xs text-rose-300">Each namespace needs a unique prefix.</p>}
        <button type="button" className={addControl} disabled={namespaces.length >= 16 || namespaces.some(([prefix]) => !prefix)}
          onClick={() => setNamespaces([...namespaces, ["", ""]])}>+ Namespace mapping</button>
      </div>
    </div>
  </details>;
}

export function ApiCollectionImport({ onImport, onPendingChange }: {
  onImport: (steps: FlowStep[]) => void;
  onPendingChange?: (pending: boolean) => void;
}) {
  const [baseUrl, setBaseUrl] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [reading, setReading] = useState(false);
  const [preview, setPreview] = useState<ApiImportPreview>();
  const [operations, setOperations] = useState<FlowStep[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const selected = operations.find(step => step.id === selectedId);

  function discard() {
    setPreview(undefined);
    setSelectedId("");
    setOperations([]);
    setError("");
    setMessage("");
    onPendingChange?.(false);
  }

  async function loadFile(file: File) {
    setReading(true);
    setError("");
    setMessage("");
    onPendingChange?.(true);
    try {
      if (file.size > 2 * 1024 * 1024) throw new Error("Import is limited to 2 MB.");
      const source = await file.text();
      // A WSDL lists available operations. Never turn them all into a sequence of calls.
      if (source.trimStart().startsWith("<")) {
        const steps = importApiCollection(source, baseUrl.trim());
        setOperations(steps);
        setSelectedId(steps.length === 1 ? steps[0].id : "");
      } else {
        setPreview(previewApiCollection(source, baseUrl.trim()));
      }
    } catch (cause) {
      setError(cause instanceof SyntaxError ? "Check the file format and try again."
        : cause instanceof Error ? cause.message : "Import failed.");
      onPendingChange?.(false);
    } finally {
      setReading(false);
    }
  }

  function addRequests(steps: FlowStep[]) {
    onImport(steps);
    discard();
    if (!onPendingChange) {
      const count = steps.length === 1 ? "1 API request" : steps.length + " API requests";
      setMessage("Added " + count + ". Review and save the flow.");
    }
  }

  function addOperation(step: FlowStep) {
    onImport([step]);
    discard();
    setMessage(onPendingChange ? "Review the XML below and supply values for the placeholders before running."
      : "Added " + step.text_content + ". Review the XML and save the flow.");
  }

  return <details className={(onPendingChange ? "mb-4" : "mt-5") + " min-w-0 rounded-xl border border-white/10 bg-white/[0.02] p-4"}>
    <summary className="cursor-pointer text-sm text-sky-300">
      <span>Import API requests</span> <span className="ml-1 text-xs text-slate-400">
        {preview ? "Select requests" : operations.length ? "Choose a SOAP operation" : "Postman · Insomnia · OpenAPI · WSDL"}
      </span>
    </summary>
    <div className="mt-3 grid min-w-0 gap-3">
      {preview ? <ApiRequestPicker preview={preview} creating={Boolean(onPendingChange)} onDiscard={discard} onAdd={addRequests} />
      : operations.length === 0 ? <>
        <p className="text-xs leading-5 text-slate-400">
          Preview a local Postman collection (JSON), Insomnia export (v4 JSON or v5 YAML/JSON), OpenAPI or Swagger file, or WSDL 1.1.
          Choose up to 250 requests from one file up to 2 MB. No requests are sent.
        </p>
        <label className={fieldLabel}>Base URL override (optional)
          <input aria-label="Imported API base URL" className={inputClass} disabled={reading} value={baseUrl} onChange={event => setBaseUrl(event.target.value)}
            placeholder="https://staging.example.com" />
          <span>For WSDL, enter the full service endpoint.</span>
        </label>
        <div className="flex flex-wrap gap-2">
          {[{ label: "Choose JSON", name: "API collection JSON file", accept: ".json,application/json" },
            { label: "Choose YAML", name: "API collection YAML file", accept: ".yaml,.yml,application/yaml,text/yaml,application/x-yaml" },
            { label: "Choose WSDL", name: "WSDL file", accept: ".wsdl,.xml,application/wsdl+xml,application/xml,text/xml" }].map(fileType =>
            <label key={fileType.name} className="cursor-pointer rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-xs font-medium text-slate-200 hover:border-sky-300/50 focus-within:outline-2 focus-within:outline-sky-300 has-disabled:opacity-50">
              {fileType.label}
              <input aria-label={fileType.name} type="file" className="sr-only" disabled={reading} accept={fileType.accept} onChange={event => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void loadFile(file);
              }} />
            </label>)}
        </div>
      </> : <>
        <label className={fieldLabel}>SOAP operation
          <select aria-label="SOAP operation" value={selectedId} className={inputClass} onChange={event => setSelectedId(event.target.value)}>
            <option value="" disabled>Choose one operation</option>
            {operations.map(step => <option key={step.id} value={step.id}>{step.text_content}</option>)}
          </select>
        </label>
        {selected && <p className="min-w-0 break-all font-mono text-xs leading-5 text-slate-300"><span className="mr-2 font-semibold text-sky-300">POST</span>{selected.api?.url}</p>}
        <p className="text-xs leading-5 text-slate-400">{onPendingChange ? "This replaces the current request with an editable SOAP template." : "This adds one editable SOAP request at the end of the flow."} Importing sends no requests.</p>
        <div className="flex flex-wrap gap-3">
          <button type="button" disabled={!selected} className="rounded-lg bg-cyan-300 px-3 py-2 text-xs font-semibold text-slate-950 disabled:opacity-50"
            onClick={() => selected && addOperation(selected)}>{onPendingChange ? "Use operation" : "Add operation"}</button>
          <button type="button" className="text-xs text-slate-300 hover:underline" onClick={discard}>Discard WSDL</button>
        </div>
      </>}
      {reading && <p role="status" className="text-xs text-slate-300">Reading file…</p>}
      {message && <p role="status" className="break-words text-xs text-cyan-200">{message}</p>}
      {error && <p role="alert" className="break-words text-xs text-rose-300">{error}</p>}
    </div>
  </details>;
}
