import { useEffect, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ProjectSelect, useProjects } from "@/components/Projects";
import type { Library } from "@/lib/case-library";
import {
  planningQuery,
  type MemberChoice,
  type PlanDetail,
  type PlanSummary,
  type PlanTemplateDetail,
  type ReleaseSummary,
} from "@/lib/release-api";
import Icon from "../navbar/Icon";
import { usePlanningAction } from "./PlanningUI";
import "./create-dialog.css";
import "./plan-templates.css";

type Props = { onClose: () => void } & (
  | { mode: "create"; source?: PlanDetail; plans?: PlanSummary[] }
  | { mode: "edit" | "launch"; template: PlanTemplateDetail; releases: ReleaseSummary[] }
);

function assignments(source?: PlanDetail | PlanTemplateDetail) {
  const selected = new Map<string, string | null>();
  for (const item of source?.cases ?? []) {
    if (item.testCaseId) selected.set(item.testCaseId, item.assigneeId);
  }
  return selected;
}

export default function TemplateDialog(props: Props) {
  const { mode, onClose } = props;
  const launching = mode === "launch";
  const template = mode === "create" ? undefined : props.template;
  const source = mode === "create" ? props.source : undefined;
  const { projectId } = useProjects();
  const [project, setProject] = useState(projectId ?? null);
  const [name, setName] = useState(mode === "edit" ? props.template.name : "");
  const [selected, setSelected] = useState(() => assignments(template ?? source));
  const [search, setSearch] = useState("");
  const [onlySelected, setOnlySelected] = useState(launching || !!source);
  const dialog = useRef<HTMLDialogElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  const client = useQueryClient();
  const action = usePlanningAction();
  const library = useQuery({ ...planningQuery<Library>("/api/case-library"), enabled: !launching });
  const people = useQuery({ ...planningQuery<MemberChoice[]>("/api/quality/assignees"), enabled: launching });
  const refresh = useMutation({
    mutationFn: (id: string) => client.fetchQuery({
      ...planningQuery<PlanTemplateDetail>("/api/test-plan-templates/" + id),
      staleTime: 0,
    }),
    onSuccess() {
      void client.invalidateQueries({ queryKey: ["planning"] });
      onClose();
    },
  });
  const copy = useMutation({
    mutationFn: (id: string) => client.fetchQuery(planningQuery<PlanDetail>("/api/test-plans/" + id)),
    onSuccess(plan) {
      setSelected(assignments(plan));
      setSearch("");
      setOnlySelected(plan.cases.some((item) => !!item.testCaseId));
    },
  });

  useEffect(() => {
    const element = dialog.current!;
    const opener = document.activeElement;
    element.showModal();
    nameInput.current?.focus();
    return () => {
      element.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  const loading = launching ? people.isLoading : library.isLoading;
  const loadError = launching ? people.error : library.error;
  const members = launching ? people.data : library.data?.members;
  const memberIds = new Set(members?.map((person) => person.id));
  const rows = new Map<string, { title: string; available: boolean }>();
  if (launching) {
    for (const item of props.template.cases) rows.set(item.testCaseId, item);
  } else {
    for (const item of library.data?.cases ?? []) {
      if (item.status !== "archived" || selected.has(item.id)) {
        rows.set(item.id, { title: item.title + (item.status === "archived" ? " · Archived" : ""), available: true });
      }
    }
    // A source case may have been removed after the last run.
    for (const id of selected.keys()) {
      if (!rows.has(id)) {
        const title = template?.cases.find((item) => item.testCaseId === id)?.title
          ?? (copy.data ?? source)?.cases.find((item) => item.testCaseId === id)?.definition.title;
        rows.set(id, { title: title ?? "Unavailable case", available: false });
      }
    }
  }
  const needle = search.trim().toLowerCase();
  const visible = [...rows].filter(([id, item]) =>
    (!onlySelected || selected.has(id)) && item.title.toLowerCase().includes(needle));
  const hasMissing = [...selected.keys()].some((id) => !rows.get(id)?.available);
  const reassign = [...selected.values()].some((id) => id && !memberIds.has(id));
  const busy = action.isPending || copy.isPending || refresh.isPending;
  const ready = name.trim() && selected.size && selected.size <= 500 && !loading && !loadError
    && !hasMissing && !reassign && !copy.isError && !busy;
  const error = refresh.error ?? action.error ?? copy.error ?? loadError;

  function assign(id: string, assignee: string | null | undefined) {
    const next = new Map(selected);
    if (assignee === undefined) next.delete(id);
    else next.set(id, assignee);
    setSelected(next);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready) return;
    const path = "/api/test-plan-templates";
    if (launching) {
      const cases = props.template.cases.map(({ testCaseId, definitionHash }) => ({
        testCaseId, definitionHash, assigneeId: selected.get(testCaseId) ?? null,
      }));
      const releaseId = new FormData(event.currentTarget).get("releaseId") || null;
      action.mutate({
        path: path + "/" + props.template.id + "/runs",
        body: { name: name.trim(), version: props.template.version, releaseId, cases },
      }, {
        onSuccess: ({ id }: PlanDetail) => {
          onClose();
          void navigate({ to: "/dashboard/test-plans/$id", params: { id } });
        },
      });
      return;
    }
    const cases = Array.from(selected, ([testCaseId, assigneeId]) => ({ testCaseId, assigneeId }));
    action.mutate({
      path: template ? path + "/" + template.id : path,
      method: template ? "PATCH" : "POST",
      body: { name: name.trim(), cases, ...(template ? { version: template.version } : { projectId: project }) },
    }, {
      onSuccess: (saved: PlanTemplateDetail) => {
        if (!template) void client.invalidateQueries({ queryKey: ["projects"] });
        onClose();
        void navigate({
          to: "/dashboard/releases",
          search: { tab: "templates", template: saved.id, project: projectId === undefined ? undefined : saved.projectId ?? "none" },
          resetScroll: !template,
        });
      },
    });
  }

  return (
    <dialog ref={dialog} className="rl-create pt-dialog" aria-labelledby="pt-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!action.isPending) onClose();
      }}>
      <form onSubmit={submit}>
        <header>
          <h2 className="font-display" id="pt-title">{launching ? "New run" : template ? "Edit template" : "New template"}</h2>
          <button type="button" aria-label="Close" disabled={action.isPending} onClick={onClose}>
            <Icon name="close" />
          </button>
        </header>
        <fieldset disabled={busy}>
          <p className="pt-help">
            {launching ? <>From <strong>{props.template.name}</strong>. Starting freezes the current case revisions.
              Assignment changes apply only to this run.</> : template
              ? "Changes apply to future runs. Existing runs keep their original scope and results."
              : "Save cases and default assignees. Each run starts with current case revisions and no results."}
          </p>
          <div className="pt-fields">
            <label>
              {launching ? "Run name" : "Template name"}
              <input className="rl-field" required ref={nameInput} value={name} maxLength={180}
                placeholder={launching ? "Build 124 regression" : "Checkout regression"}
                onChange={(e) => setName(e.target.value)} />
            </label>
            {mode === "create" && <label>Project<ProjectSelect value={project} onChange={setProject} /></label>}
            {launching && (
              <label>
                Release
                <select className="rl-field" name="releaseId" aria-label="Release">
                  <option value="">Independent run</option>
                  {props.releases.filter((item) => !["released", "archived"].includes(item.status)).map((item) =>
                    <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
              </label>
            )}
          </div>
          {mode === "create" && props.plans && (
            <label>
              Start from plan
              <select className="rl-field" aria-label="Start from plan" value={copy.variables ?? ""}
                onChange={(e) => {
                  if (e.target.value) copy.mutate(e.target.value);
                  else {
                    copy.reset();
                    setSelected(new Map());
                    setOnlySelected(false);
                  }
                }}>
                <option value="">Start with an empty selection</option>
                {props.plans.map((plan) => <option key={plan.id} value={plan.id}>{plan.name}</option>)}
              </select>
              <span className="pt-help">Choosing a plan replaces the current selection and default assignees.</span>
            </label>
          )}
          {source && <p className="pt-help">Selection from <strong>{source.name}</strong></p>}
          {(copy.data ?? source)?.cases.some((item) => !item.testCaseId) && (
            <p role="status">Deleted cases from the source plan were left out.</p>
          )}
          {copy.isPending && <p role="status">Loading plan…</p>}
          {copy.isError && <p role="status">Choose another plan or start with an empty selection.</p>}
          <div>
            <div className="pt-filter">
              <input type="search" className="rl-field" aria-label="Find test cases" placeholder="Find test cases"
                value={search} onChange={(e) => setSearch(e.target.value)} />
              {!launching && (
                <label><input type="checkbox" checked={onlySelected}
                  onChange={(e) => setOnlySelected(e.target.checked)} /> Selected only</label>
              )}
            </div>
            <div className="pt-list" role="group" aria-label={launching ? "Run scope" : "Choose test cases"}>
              {loading ? <p role="status">Loading cases and testers…</p> : !loadError && visible.map(([id, item]) => {
                const current = selected.get(id);
                return (
                  <div key={id} data-chosen={current !== undefined}>
                    {launching ? <span>{item.title}</span> : (
                      <label>
                        <input type="checkbox" aria-label={item.title} checked={current !== undefined}
                          disabled={current === undefined && selected.size >= 500}
                          onChange={(e) => assign(id, e.target.checked ? null : undefined)} />
                        <span>{item.title}{!item.available && " · Unavailable"}</span>
                      </label>
                    )}
                    {current !== undefined && item.available && (
                      <select className="rl-field" aria-label={"Assignee for " + item.title}
                        value={current ?? ""} onChange={(e) => assign(id, e.target.value || null)}>
                        <option value="">Unassigned</option>
                        {current && !memberIds.has(current) && <option value={current} disabled>Unavailable tester</option>}
                        {members?.map((person) => <option key={person.id} value={person.id}>
                          {person.name || ("email" in person && person.email)}
                        </option>)}
                      </select>
                    )}
                  </div>
                );
              })}
              {!loading && !loadError && !visible.length && <p>No matching cases. Check the search or selection.</p>}
            </div>
          </div>
          {!loading && !loadError && hasMissing && <p role="alert">Deselect unavailable cases to continue.</p>}
          {!loading && !loadError && reassign && <p role="alert">Replace or clear unavailable testers to continue.</p>}
          {error && <p role="alert">{error.message} {template && action.error && (
            <>Discard unsaved changes and check the latest cases.{" "}
              <button type="button" onClick={() => refresh.mutate(template.id)}>
                {refresh.isPending ? "Refreshing…" : "Refresh preview"}
              </button>
            </>
          )} {loadError && (
            <button type="button" onClick={() => void (launching ? people : library).refetch()}>Retry</button>
          )}</p>}
        </fieldset>
        <footer>
          <span role="status">{selected.size} {selected.size === 1 ? "case" : "cases"} selected
            {selected.size >= 500 && " · 500 maximum"}</span>
          <button type="button" className="rl-button" disabled={action.isPending} onClick={onClose}>Cancel</button>
          <button className="rl-button rl-primary" type="submit" disabled={!ready}>
            {action.isPending ? (launching ? "Starting…" : "Saving…") : launching ? "Start run" : "Save template"}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
