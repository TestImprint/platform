import { useState, useRef, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { motion, useReducedMotion } from "framer-motion";
import type { TestCaseDetail } from "@/lib/types";
import { fetchJson } from "@/lib/fetch-json";
import { useAuth } from "@/lib/auth";
import { healthNames, stageNames, tagsOf, type Library, type LibraryCase } from "@/lib/case-library";
import { button, caption, field, pin, primary, versionOf, type Submit } from "./ui";
import type { Open } from "./LibraryActions";

export function Inspector({ row, data, close, editable, manager, submit, open, busy, error }: {
  row: LibraryCase; data: Library; close: () => void; editable: boolean; manager: boolean;
  submit: Submit; open: Open; busy: boolean; error: string;
}) {
  const { user } = useAuth();
  const detail = useQuery({
    queryKey: ["test-cases", row.id, "preview", row.revision],
    queryFn: ({ signal }) => fetchJson<TestCaseDetail>("/api/test-cases/" + row.id, { signal }),
  });
  const focus = useRef<HTMLButtonElement>(null);
  const [note, setNote] = useState("");
  const reduced = useReducedMotion();
  useEffect(() => {
    const prior = document.activeElement;
    focus.current?.focus({ preventScroll: true });
    focus.current?.scrollIntoView({ block: "nearest" });
    return () => { if (prior instanceof HTMLElement && prior.isConnected) prior.focus({ preventScroll: true }); };
  }, []);
  const { review } = row;
  const memberName = (id: string | null) => data.members.find(m => m.id === id)?.name ?? "Unassigned";
  const needsWork = row.health.includes("required") || row.health.includes("incomplete");
  function move(action: string) {
    void submit({ op: "review", target: pin(row), move: action, note }).then(ok => { if (ok) setNote(""); });
  }
  return <motion.aside aria-label="Case preview" initial={reduced ? false : { opacity: 0, x: 22 }} animate={{ opacity: 1, x: 0 }}
    onKeyDown={e => { if (e.key === "Escape") close(); }}
    className="order-first min-w-0 space-y-4 overflow-y-auto rounded-xl border border-white/10 bg-slate-950 p-4 text-sm text-slate-300 [overflow-wrap:anywhere] xl:sticky xl:top-16 xl:order-last xl:max-h-[calc(100dvh-6rem)]">
    <header className="flex items-center justify-between gap-2">
      <Link className="font-semibold text-cyan-300 hover:underline" to="/dashboard/test-cases/$id" params={{ id: row.id }}>Open case ↗</Link>
      <button aria-label="Close preview" ref={focus} className={button} onClick={close}>×</button>
    </header>
    <div>
      <h2 className="font-display text-lg font-semibold text-white">{row.title}</h2>
      <p className="mt-1 text-xs capitalize text-slate-400">{row.priority} · {row.status} · {row.automationStatus || "Not automated"}</p>
    </div>
    {row.description && <p className="whitespace-pre-wrap">{row.description}</p>}
    <dl className="space-y-2 text-xs">
      <div><dt className={caption}>Assignee</dt><dd>{memberName(row.assigneeId)}</dd></div>
      {tagsOf(row.tags).length > 0 && <div><dt className={caption}>Tags</dt><dd>{tagsOf(row.tags).join(", ")}</dd></div>}
      {data.fields.map(f => <div key={f.id}><dt className={caption}>{f.name}{f.required ? " *" : ""}</dt>
        <dd>{row.fields[f.id] || "—"}</dd></div>)}
    </dl>
    {editable && <button className={button + " text-xs"} onClick={() => open({ kind: "edit", rows: [row] })}>Edit case fields</button>}
    {row.health.length > 0 && <ul className="rounded-lg bg-amber-400/10 px-3 py-2 text-xs leading-5 text-amber-300">
      {row.health.map(key => <li key={key}>{healthNames[key]}</li>)}
    </ul>}
    <section className="space-y-2 border-t border-white/10 pt-4 text-xs">
      <h3 className="font-semibold text-white">Approval · {stageNames[review.stage]}</h3>
      {review.submittedBy && <p>Submitted by {memberName(review.submittedBy)}</p>}
      {review.approvedBy && <p>Approved by {memberName(review.approvedBy)}</p>}
      {review.note && <p className="whitespace-pre-wrap">{review.note}</p>}
      {editable && <fieldset disabled={busy} className="flex flex-wrap gap-2">
        <input maxLength={500} aria-label="Review note" placeholder="Optional review note" className={field + " w-full"} value={note} onChange={e => setNote(e.target.value)} />
        {review.stage === "draft" && <button className={primary} disabled={needsWork} onClick={() => move("submit")}>Submit for review</button>}
        {review.stage === "review" && (manager && review.submittedBy !== user?.id
          ? <button className={primary} onClick={() => move("approve")}>Approve</button>
          : <p className="text-slate-400">A different user with Manage quality must approve this version.</p>)}
        {review.stage === "approved" && manager && <button className={primary} onClick={() => move("publish")}>Publish</button>}
        {review.stage !== "draft" && <button className={button} onClick={() => move("return")}>Return to draft</button>}
      </fieldset>}
      {error && <p className="text-rose-400">{error}</p>}
    </section>
    <section className="border-t border-white/10 pt-4">
      <h3 className="text-xs font-bold text-white">Steps · {row._count?.steps ?? 0}</h3>
      {row.flow && <p className="my-2 text-xs text-cyan-300">Flow · {row.flow.name}</p>}
      {detail.isPending && <p role="status">Loading steps…</p>}
      {detail.error && <p role="alert">{detail.error.message}</p>}
      <ol className="divide-y divide-white/10">
        {detail.data?.steps.map((step, idx) => {
          const shared = data.shared.find(item => item.links.some(link => link.stepId === step.id));
          return <li key={step.id} className="space-y-1 py-3" style={{ paddingLeft: Math.min(4, step.qaseDepth ?? 0) * 8 }}>
            <div className="flex gap-2"><span className="text-xs text-slate-400">{idx + 1}</span>
              <p className="whitespace-pre-wrap text-white">{step.instruction}</p></div>
            {step.expectedResult && <p className="whitespace-pre-wrap text-xs"><span className="text-emerald-300">Expected </span>{step.expectedResult}</p>}
            {shared && <p className="text-xs text-slate-400">Shared · {shared.name} {editable && <button className="text-cyan-300" disabled={busy}
              onClick={() => void submit({ op: "detach", ...versionOf(shared), caseId: row.id })}>Detach</button>}</p>}
          </li>;
        })}
      </ol>
    </section>
  </motion.aside>;
}
