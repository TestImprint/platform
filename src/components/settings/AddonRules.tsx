import { useId, useState } from "react";
import { addonManifestSchema, type AddonManifest } from "@/lib/addons";

const details = {
  "recorder.suggestSelector": {
    scope: "Live inspector",
    description: "Find a unique selector using your preferred test attributes. Flag selectors that depend on position or match several elements.",
    permission: "Checks the selected element and its test attributes in the live inspector.",
    tone: "bg-cyan-300/10 text-cyan-300",
    icon: "M8 3H5a2 2 0 0 0-2 2v3m13-5h3a2 2 0 0 1 2 2v3M3 16v3a2 2 0 0 0 2 2h3m2-11 11 4-5 2-2 5-4-11Z",
  },
  "recorder.repeatClicks": {
    scope: "Live recorder and saved flows",
    description: "Spot back-to-back clicks on the same selector in the same page, tab and frame.",
    permission: "Compares the selector, page, tab, frame and timing of consecutive clicks.",
    tone: "bg-amber-300/10 text-amber-300",
    icon: "M9 2v3M2 9h3m-1.8-5.8 2.1 2.1M16 2l-2.5 3M2 16l3-2.5M9 9l12 4-5 2 4 4-1 1-4-4-2 5-4-12Z",
  },
  "recorder.navigationWatch": {
    scope: "Live recorder and saved flows",
    description: "Flag navigation to an HTTP address or a different hostname, including a new subdomain.",
    permission: "Checks protocols and hostnames in recorded browser steps.",
    tone: "bg-blue-300/10 text-blue-300",
    icon: "M3 12a9 9 0 1 0 18 0 9 9 0 0 0-18 0Zm4.8 4.2 2.7-5.7 5.7-2.7-2.7 5.7-5.7 2.7Z",
  },
  "recorder.assertionCoach": {
    scope: "After recording and in saved flows",
    description: "Get a reminder to verify an outcome when the last action or the entire flow lacks an assertion.",
    permission: "Checks the order of actions and assertions when recording stops or a saved flow opens.",
    tone: "bg-emerald-300/10 text-emerald-300",
    icon: "M19 9v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h9m-6 6 4 4L21 4",
  },
};

export function addonDetails(manifest: AddonManifest) {
  return details[manifest.capabilities[0]];
}

export function AddonTitle({ manifest }: { manifest: AddonManifest }) {
  const { icon, tone, scope } = addonDetails(manifest);
  return <div className="flex min-w-0 items-center gap-3">
    <span className={"grid size-10 shrink-0 place-items-center rounded-lg " + tone}>
      <svg aria-hidden="true" viewBox="0 0 24 24" className="size-[22px]" fill="none" stroke="currentColor"
        strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d={icon} /></svg>
    </span>
    <div className="min-w-0">
      <h3 className="font-display text-base font-semibold leading-6 text-white">{manifest.name}</h3>
      <p className="text-xs leading-5 text-slate-400">{scope}</p>
    </div>
  </div>;
}

export function RuleSummary({ manifest }: { manifest: AddonManifest }) {
  if ("recorder" in manifest) {
    const rules = manifest.recorder;
    const warnings = [rules.warnOnPositionalSelectors && "position", rules.warnOnMultipleMatches && "multiple matches"].filter(Boolean);
    return <>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-xs text-cyan-100">
        {rules.preferredAttributes.map((key, i) => <span key={key} className="break-all">
          {i > 0 && <span aria-hidden="true" className="mr-2 text-slate-500">→</span>}{key}
        </span>)}
      </p>
      <p>{warnings.length ? "Warn on " + warnings.join(" and ") + "." : "Selector warnings are off."}</p>
    </>;
  }
  if ("repeatClicks" in manifest) return <p>Flag consecutive clicks on the same target within <strong>{manifest.repeatClicks.windowMs} ms</strong>.</p>;
  if ("navigationWatch" in manifest) {
    const { warnOnHttp, warnOnHostChange } = manifest.navigationWatch;
    return <p>Warn about {[warnOnHttp && "HTTP navigation", warnOnHostChange && "hostname changes"].filter(Boolean).join(" and ")}.</p>;
  }
  return <p>Suggest an assertion if none appears {manifest.assertionCoach.checkAfterLastAction ? "after the last action" : "anywhere in the flow"}.</p>;
}

export function Sample({ manifest }: { manifest: AddonManifest }) {
  let example;
  if ("recorder" in manifest) {
    const { preferredAttributes, warnOnPositionalSelectors } = manifest.recorder;
    example = <>
      <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
        <span className="text-slate-400">Recorded</span><code className="break-all">button:nth-of-type(2)</code>
        <span className="text-cyan-300">Suggested</span><code className="break-all text-cyan-200">[{preferredAttributes[0]}="checkout"]</code>
      </div>
      {warnOnPositionalSelectors && <p>Reordering the buttons could change the target.</p>}
    </>;
  } else if ("repeatClicks" in manifest) {
    const delay = Math.floor(manifest.repeatClicks.windowMs / 2);
    example = <>
      <code className="text-cyan-200">Click Pay → {delay} ms → Click Pay</code>
      <p>These clicks are within {manifest.repeatClicks.windowMs} ms. Check whether the second click was intentional.</p>
    </>;
  } else if ("navigationWatch" in manifest) {
    const { warnOnHttp, warnOnHostChange } = manifest.navigationWatch;
    example = <>
      <code className="break-all text-cyan-200">https://shop.example.test<br />→ {warnOnHttp ? "http" : "https"}://{warnOnHostChange ? "pay" : "shop"}.example.test</code>
      {warnOnHttp && <p>This step uses HTTP. Check whether HTTPS is available.</p>}
      {warnOnHostChange && <p>The hostname changed. Confirm the destination.</p>}
    </>;
  } else {
    example = <>
      <code className="text-cyan-200">{manifest.assertionCoach.checkAfterLastAction && "Assert total → "}Click Pay → End</code>
      <p>Consider checking that a receipt appears after payment.</p>
    </>;
  }
  return <figure className="grid min-w-0 content-start gap-2 rounded-lg border border-white/10 bg-[#0e141c] px-4 py-3 text-xs leading-5 text-slate-300">
    <figcaption className="font-medium text-white">Sample preview</figcaption>
    {example}
  </figure>;
}

const field = "my-1.5 block w-full min-w-0 rounded-lg border border-white/15 bg-[#10151d] px-3 py-2.5 font-mono text-sm! text-white";
const hint = "text-xs leading-5 text-slate-400";

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (next: boolean) => void }) {
  return <label className="flex items-center gap-2.5">
    <input className="size-4 shrink-0 accent-cyan-300" type="checkbox" checked={checked} onChange={event => onChange(event.target.checked)} />
    {label}
  </label>;
}

export function Configure({ manifest, busy, cancel, save }: {
  manifest: AddonManifest;
  busy: boolean;
  cancel: () => void;
  save: (manifest: AddonManifest) => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState(manifest);
  const [input, setInput] = useState("recorder" in manifest ? manifest.recorder.preferredAttributes.join(", ")
    : "repeatClicks" in manifest ? String(manifest.repeatClicks.windowMs) : "");
  const candidate = "recorder" in draft
    ? { ...draft, recorder: { ...draft.recorder, preferredAttributes: input.split(",").map(value => value.trim()) } }
    : "repeatClicks" in draft ? { ...draft, repeatClicks: { windowMs: Number(input) } } : draft;
  const result = addonManifestSchema.safeParse(candidate);
  const changed = result.success && JSON.stringify(result.data) !== JSON.stringify(manifest);

  return <form className="grid min-w-0 gap-4" onSubmit={event => {
    event.preventDefault();
    if (result.success && changed && !busy) save(result.data);
  }}>
    <div className="grid min-w-0 gap-4 @2xl:grid-cols-2">
      <fieldset disabled={busy} className="grid min-w-0 content-start gap-3 text-sm text-slate-200">
        {"recorder" in draft && <>
          <div>
            <label htmlFor={id} className="font-medium">Preferred attributes</label>
            <input id={id} value={input} onChange={event => setInput(event.target.value)} className={field}
              aria-invalid={!result.success} aria-describedby={id + "-help"} spellCheck={false} autoComplete="off" />
            <p className={hint} id={id + "-help"}>Enter 1–8 unique test attributes in priority order, separated by commas. For example, data-qa, data-cy, data-testid.</p>
          </div>
          <Toggle label="Warn on positional selectors" checked={draft.recorder.warnOnPositionalSelectors}
            onChange={value => setDraft({ ...draft, recorder: { ...draft.recorder, warnOnPositionalSelectors: value } })} />
          <Toggle label="Warn on multiple matches" checked={draft.recorder.warnOnMultipleMatches}
            onChange={value => setDraft({ ...draft, recorder: { ...draft.recorder, warnOnMultipleMatches: value } })} />
        </>}
        {"repeatClicks" in draft && <div>
          <label htmlFor={id} className="font-medium">Click interval (ms)</label>
          <input id={id} type="number" min="100" max="5000" step="1" required value={input} onChange={event => setInput(event.target.value)}
            className={field} aria-invalid={!result.success} aria-describedby={id + "-help"} />
          <p className={hint} id={id + "-help"}>Use 100–5000 milliseconds. Both clicks must target the same selector on the same page, tab and frame.</p>
        </div>}
        {"navigationWatch" in draft && <>
          <Toggle label="Warn on HTTP navigation" checked={draft.navigationWatch.warnOnHttp}
            onChange={value => setDraft({ ...draft, navigationWatch: { ...draft.navigationWatch, warnOnHttp: value } })} />
          <Toggle label="Warn on hostname changes" checked={draft.navigationWatch.warnOnHostChange}
            onChange={value => setDraft({ ...draft, navigationWatch: { ...draft.navigationWatch, warnOnHostChange: value } })} />
          <p className={hint}>Hostname changes include subdomains. Select at least one warning.</p>
        </>}
        {"assertionCoach" in draft && <>
          <Toggle label="Check after the last action" checked={draft.assertionCoach.checkAfterLastAction}
            onChange={value => setDraft({ ...draft, assertionCoach: { checkAfterLastAction: value } })} />
          <p className={hint}>Turn this off to accept an assertion anywhere in the flow.</p>
        </>}
        {!result.success && <p role="alert" className="text-sm text-rose-300">
          {"recorder" in draft ? "Use 1–8 distinct lowercase test attributes such as data-qa."
            : "repeatClicks" in draft ? "Enter a whole number from 100 to 5000." : "Keep at least one navigation warning enabled."}
        </p>}
      </fieldset>
      {result.success && <Sample manifest={result.data} />}
    </div>
    <p className={hint}>Saving disables this add-on until you enable it again. Other add-ons keep running.</p>
    <div className="flex flex-wrap gap-2">
      <button type="submit" className="min-h-10 rounded-lg bg-cyan-300 px-4 text-sm! font-medium! text-slate-950 hover:bg-cyan-200 disabled:opacity-45" disabled={busy || !changed}>Save changes</button>
      <button type="button" className="min-h-10 rounded-lg border border-white/15 px-4 text-sm! text-slate-200 hover:bg-white/5" disabled={busy} onClick={cancel}>Cancel</button>
    </div>
  </form>;
}
