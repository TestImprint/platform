import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useAuth } from "@/lib/auth";
import { fetchJson } from "@/lib/fetch-json";
import { field, secondary, hint, danger } from "../qase/shared";

export type SuiteMembership = {
  id: string;
  parentId: string | null;
  testCases: { id: string; title: string; status: string; priority: string }[];
};
type Members = {
  cases: { id: string; title: string; suiteId: string | null }[];
  suites: { id: string; name: string; parentId: string | null }[];
};

function parentOptions(suites: Members["suites"], id: string) {
  const parents = new Map(suites.map(item => [item.id, item.parentId]));
  return suites.filter(item => {
    let parent: string | null = item.id;
    const seen = new Set<string>();
    while (parent) {
      if (parent === id || seen.has(parent)) return false;
      seen.add(parent);
      parent = parents.get(parent) ?? null;
    }
    return true;
  });
}

export default function SuiteCases({ suite, editable }: { suite: SuiteMembership; editable: boolean }) {
  const { user } = useAuth();
  const client = useQueryClient();
  const { data, error } = useQuery({
    queryKey: ["suites", "members", user?.activeWorkspace?.id],
    queryFn: ({ signal }) => fetchJson<Members>("/api/sync/members", { signal }),
    enabled: !!user?.activeWorkspace,
  });
  const cases = suite.testCases ?? [];
  const parent = data?.suites.find(item => item.id === suite.parentId);
  const children = data?.suites.filter(item => item.parentId === suite.id) ?? [];
  const [parentId, setParentId] = useState<string | undefined>();
  const [caseId, setCaseId] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [failure, setFailure] = useState("");
  const unassigned = data?.cases.filter(item => !item.suiteId) ?? [];

  async function save(path: "parent" | "members", body: object, success: string) {
    setSaving(true);
    setFailure("");
    setMessage("");
    try {
      await fetchJson("/api/sync/suites/" + suite.id + "/" + path, {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      setMessage(success);
    } catch (err) {
      setFailure(err instanceof Error ? err.message : "Could not update this suite.");
    } finally {
      await client.invalidateQueries({ queryKey: ["suites"] });
      setCaseId("");
      setParentId(undefined);
      setSaving(false);
    }
  }

  function changeCase(id: string, add: boolean) {
    const previousCaseIds = cases.map(item => item.id);
    const caseIds = add ? [...previousCaseIds, id] : previousCaseIds.filter(current => current !== id);
    return save("members", { caseIds, previousCaseIds }, add ? "Case added." : "Case removed from this suite.");
  }

  return (
    <section aria-labelledby="suite-cases" className="panel mt-6 min-w-0 space-y-4 p-4 sm:p-6">
      <div>
        <h2 id="suite-cases" className="font-display text-xl font-bold text-white">Manual test cases <span className="text-slate-400">({cases.length})</span></h2>
        <p className="mt-1 text-sm leading-6 text-slate-400">Group cases here for review and sync. Suite runs only execute the flows below.</p>
      </div>
      {parent && <p className="text-sm text-slate-400">Parent suite <Link className="text-cyan-300 hover:underline" to="/dashboard/suites/$id" params={{ id: parent.id }}>{parent.name}</Link></p>}
      {children.length > 0 && <div className="flex flex-wrap items-center gap-2 text-sm text-slate-400">
        Child suites
        {children.map(child => <Link key={child.id} className="rounded-md bg-white/5 px-2 py-1 text-cyan-300 hover:underline" to="/dashboard/suites/$id" params={{ id: child.id }}>{child.name}</Link>)}
      </div>}
      {editable && data && (
        <fieldset disabled={saving} className="grid min-w-0 gap-3 md:grid-cols-2">
          <div className="flex min-w-0 items-end gap-2">
            <label className="min-w-0 flex-1 space-y-1 text-sm text-slate-300">
              <span>Unassigned case</span>
              <select aria-label="Unassigned case" className={field} value={caseId} onChange={event => setCaseId(event.target.value)}>
                <option value="">{unassigned.length ? "Choose a case" : "No unassigned cases"}</option>
                {unassigned.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
              </select>
            </label>
            <button type="button" className={secondary} disabled={!caseId} onClick={() => changeCase(caseId, true)}>Add case</button>
          </div>
          {data.suites.length > 1 && (
            <div className="flex min-w-0 items-end gap-2">
              <label className="min-w-0 flex-1 space-y-1 text-sm text-slate-300">
                <span>Parent suite</span>
                <select aria-label="Parent suite" className={field} value={parentId ?? suite.parentId ?? ""} onChange={event => setParentId(event.target.value)}>
                  <option value="">Top level</option>
                  {parentOptions(data.suites, suite.id).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
              </label>
              <button type="button" className={secondary} disabled={parentId === undefined || parentId === (suite.parentId ?? "")}
                onClick={() => save("parent", { parentId: parentId || null }, "Parent suite updated.")}>Save parent</button>
            </div>
          )}
        </fieldset>
      )}
      {(error || failure) && <p className="text-sm text-rose-300" role="alert">{failure || error?.message}</p>}
      <p role="status" className="text-sm text-emerald-300 empty:hidden">{saving ? "Updating suite…" : message}</p>
      {cases.length > 0 ? (
        <ul className="max-h-64 divide-y divide-white/10 overflow-auto border-t border-white/10">
          {cases.map(item => (
            <li key={item.id} className="flex min-w-0 items-center justify-between gap-3 px-1 py-2">
              <div className="min-w-0 [overflow-wrap:anywhere]">
                <Link to="/dashboard/test-cases/$id" params={{ id: item.id }} className="text-sm font-medium text-white hover:text-cyan-300">{item.title}</Link>
                <p className={hint + " capitalize"}>{item.status} · {item.priority} priority</p>
              </div>
              {editable && <button type="button" disabled={saving} className={danger} aria-label={"Remove case " + item.title} onClick={() => changeCase(item.id, false)}>Remove</button>}
            </li>
          ))}
        </ul>
      ) : <p className={hint}>No cases assigned to this suite.</p>}
    </section>
  );
}
