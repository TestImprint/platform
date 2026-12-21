import { useProjectSelection, ProjectBadge } from "@/components/Projects";
import { useState } from "react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import type { PlanSummary, ReleaseSummary } from "@/lib/release-api";
import { Glyph, titleCase } from "../run-history/presentation";
import Icon from "../navbar/Icon";
import PlanTemplates from "./PlanTemplates";
import { compareTargets, StateLabel, SymbolIcon, TargetDate } from "./releaseUi";

const limit = 12;
type Props = {
  releases: ReleaseSummary[];
  plans: PlanSummary[];
  selected?: string;
  select: (id: string) => void;
  releasesLoading: boolean;
  plansLoading: boolean;
  releasesFailed: boolean;
  plansFailed: boolean;
  canWrite: boolean;
};
type Group = "releases" | "plans";
type Sort = "default" | "name" | "newest" | "target";

function ReleaseRow({
  check,
  item,
  active,
  select,
}: {
  check: React.ReactNode;
  item: ReleaseSummary;
  active: boolean;
  select: (id: string) => void;
}) {
  return (
    <li className="rl-row" data-selected={active}>
      {check}
      <Link to="/dashboard/releases/$id" params={{ id: item.id }} className="rl-row-link">
        <strong className="rl-name">
          <SymbolIcon name="release" />
          {item.name} <ProjectBadge id={item.projectId} />
        </strong>
        <StateLabel status={item.status} />
        <span className="rl-date">
          <Glyph name="calendar" />
          <TargetDate value={item.targetDate} />
        </span>
        <span>
          {item._count?.testPlans ?? "—"}
          <span className="rl-mobile"> {item._count?.testPlans === 1 ? "plan" : "plans"}</span>
        </span>
        <span>
          {item._count?.requirements ?? "—"}
          <span className="rl-mobile"> {item._count?.requirements === 1 ? "requirement" : "requirements"}</span>
        </span>
        <Icon name="next" />
      </Link>
      <button
        type="button"
        aria-label={"Preview " + item.name}
        aria-pressed={active}
        title={active ? "Showing readiness" : "Preview readiness"}
        onClick={() => select(item.id)}
      >
        <SymbolIcon name="eye" />
      </button>
    </li>
  );
}

function PlanRow({ item }: { item: PlanSummary }) {
  return (
    <li className="rl-row">
      <Link to="/dashboard/test-plans/$id" params={{ id: item.id }} className="rl-row-link">
        <strong className="rl-name">
          <SymbolIcon name="plan" />
          {item.name}
        </strong>
        <StateLabel status={item.status} />
        <span className="rl-parent">{item.release?.name ?? "Independent plan"}</span>
        <span>
          {item._count?.cases ?? "—"}
          <span className="rl-mobile"> {item._count?.cases === 1 ? "case" : "cases"}</span>
        </span>
        <span className="rl-method">
          {item.suiteId ? (
            <>
              <Icon name="suite" />
              Suite linked
            </>
          ) : (
            <>
              <SymbolIcon name="manual" size={15} />
              Manual only
            </>
          )}
        </span>
        <Icon name="next" />
      </Link>
    </li>
  );
}

function CatalogRows({ group, ...props }: Props & { group: Group }) {
  const plans = group === "plans";
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [scope, setScope] = useState("");
  const [sort, setSort] = useState<Sort>("default");
  const [page, setPage] = useState(0);
  const term = search.trim().toLowerCase();
  const filtered = !!(search || status || scope);
  const loading = plans ? props.plansLoading : props.releasesLoading;
  const failed = plans ? props.plansFailed : props.releasesFailed;
  const noun = plans ? "test plans" : "releases";
  function matches(item: ReleaseSummary | PlanSummary, parent = "") {
    return (
      (!status || item.status === status) &&
      (!term || [item.name, item.description, parent].some((value) => value?.toLowerCase().includes(term)))
    );
  }
  function compare(a: ReleaseSummary | PlanSummary, b: ReleaseSummary | PlanSummary) {
    if (sort === "name") return a.name.localeCompare(b.name, undefined, { numeric: true });
    if (sort === "target" && "targetDate" in a && "targetDate" in b) {
      return compareTargets(a, b);
    }
    return sort === "newest" ? Date.parse(b.createdAt) - Date.parse(a.createdAt) : 0;
  }
  const releases = plans ? [] : props.releases.filter((item) => matches(item)).sort(compare);
  const testPlans = !plans
    ? []
    : props.plans
        .filter(
          (item) =>
            matches(item, item.release?.name ?? "Independent plan") &&
            (!scope || scope === (item.releaseId ?? "independent")),
        )
        .sort(compare);
  const selection = useProjectSelection("releaseIds", releases);
  const total = releases.length + testPlans.length;
  const currentPage = Math.min(page, Math.max(0, Math.ceil(total / limit) - 1));
  const start = currentPage * limit;
  const empty = !filtered && (plans ? props.plans.length : props.releases.length) === 0;
  const reset = () => {
    setStatus("");
    setSearch("");
    setScope("");
    setPage(0);
  };
  const names = plans
    ? ["Test plan", "Status", "Release", "Cases", "Execution"]
    : ["Release", "Status", "Target date", "Test plans", "Requirements"];
  return (
    <>
      <div className="rl-tools">
        <label className="rl-search">
          <Glyph name="search" />
          <input
            type="search"
            placeholder={"Search " + noun}
            aria-label={"Search " + noun}
            value={search}
            onChange={(e) => {
              setPage(0);
              setSearch(e.target.value);
            }}
          />
        </label>
        <select
          aria-label="Filter by status"
          className="rl-field"
          value={status}
          onChange={(e) => {
            setPage(0);
            setStatus(e.target.value);
          }}
        >
          <option value="">All statuses</option>
          {["active", "draft", plans ? "completed" : "released", "archived"].map((value) => (
            <option key={value} value={value}>
              {titleCase(value)}
            </option>
          ))}
        </select>
        {plans && (
          <select
            aria-label="Filter by release"
            className="rl-field rl-scope"
            value={scope}
            onChange={(e) => {
              setPage(0);
              setScope(e.target.value);
            }}
          >
            <option value="">All releases</option>
            <option value="independent">Independent plans</option>
            {props.releases.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        )}
        {filtered && (
          <button type="button" className="rl-link" onClick={reset}>
            Clear filters
          </button>
        )}
        <label className="rl-sort">
          <Glyph name="sort" />
          <select
            aria-label={"Sort " + noun}
            value={sort}
            onChange={(e) => {
              setSort(e.target.value as Sort);
              setPage(0);
            }}
          >
            <option value="default">{plans ? "Newest first" : "Active first"}</option>
            {!plans && <option value="newest">Newest first</option>}
            {!plans && <option value="target">Target date</option>}
            <option value="name">Name A–Z</option>
          </select>
        </label>
      </div>
      {loading ? (
        <p className="rl-message" role="status">
          Loading {noun}…
        </p>
      ) : total > 0 ? (
        <>
          {selection.controls}
          <div className="rl-grid" data-group={group}>
            <div className="rl-labels" aria-hidden="true">
              {names.map((name) => (
                <span key={name}>{name}</span>
              ))}
            </div>
            <ul aria-label={plans ? "Test plans" : "Releases"}>
              {releases.slice(start, start + limit).map((item) => (
                <ReleaseRow check={selection.check(item.id, item.name)}
                  key={item.id}
                  item={item}
                  active={props.selected === item.id}
                  select={props.select}
                />
              ))}
              {testPlans.slice(start, start + limit).map((item) => (
                <PlanRow key={item.id} item={item} />
              ))}
            </ul>
          </div>
          {total > limit && (
            <div className="rl-pages">
              <span>
                {Math.min(start + 1, total)}–{Math.min(start + limit, total)} of {total}
              </span>
              <button
                className="rl-button"
                type="button"
                disabled={!currentPage}
                onClick={() => setPage(currentPage - 1)}
              >
                Previous
              </button>
              <button
                className="rl-button"
                type="button"
                disabled={start + limit >= total}
                onClick={() => setPage(currentPage + 1)}
              >
                Next
              </button>
            </div>
          )}
        </>
      ) : (
        !failed && (
          <div className="rl-empty" role="status">
            <SymbolIcon name={plans ? "plan" : "release"} size={32} />
            <h3>{empty ? "No " + noun + " yet" : "No matching " + noun}</h3>
            <p>
              {!empty
                ? "Try another search or clear the filters."
                : !props.canWrite
                  ? "New " + noun + " will appear here."
                  : plans
                    ? "Create a test plan for a release or run an independent cycle."
                    : "Create a release to track test results and requirements for a delivery."}
            </p>
          </div>
        )
      )}
    </>
  );
}

export default function ReleaseCatalog(props: Props) {
  const { tab: group = "releases", template } = useSearch({ from: "/dashboard/releases/" });
  const navigate = useNavigate();
  function show(tab?: "plans" | "templates") {
    void navigate({
      to: "/dashboard/releases",
      search: (prev) => ({ ...prev, tab, template: undefined }),
      resetScroll: false,
      replace: true,
    });
  }
  return (
    <section aria-label="Releases and test plans" className="rl-catalog">
      <div className="rl-tabs">
        {(["releases", "plans"] as const).map((name) => {
          const label = name === "releases" ? "Releases" : "Test plans";
          const loading = name === "releases" ? props.releasesLoading : props.plansLoading;
          const failed = name === "releases" ? props.releasesFailed : props.plansFailed;
          return (
            <button
              type="button"
              key={name}
              aria-pressed={group === name}
              aria-label={label}
              aria-describedby={"rl-count-" + name}
              onClick={() => show(name === "plans" ? name : undefined)}
            >
              {label}
              <span id={"rl-count-" + name}>{loading || failed ? "—" : props[name].length}</span>
            </button>
          );
        })}
        <button type="button" aria-pressed={group === "templates"} onClick={() => show("templates")}>
          Templates
        </button>
      </div>
      {group === "templates"
        ? <PlanTemplates canWrite={props.canWrite} selectedId={template} plans={props.plans} releases={props.releases} />
        : <CatalogRows key={group} group={group} {...props} />}
    </section>
  );
}
