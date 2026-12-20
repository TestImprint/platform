import { ProjectBadge } from "@/components/Projects";
import type { RunHistoryData, RunHistoryFilters, RunHistoryRow } from "@/lib/run-history";
import Icon from "../navbar/Icon";
import { Created, duration, flowName, Glyph, RunStatus, shortId, titleCase } from "./presentation";

type Props = {
  data: RunHistoryData;
  filters: RunHistoryFilters;
  update: (filters: RunHistoryFilters) => void;
  highlighted?: string;
  highlight: (id?: string) => void;
  inspect: (run: RunHistoryRow) => void;
};

function SortHeader({
  field,
  label,
  filters,
  update,
  className,
}: Pick<Props, "filters" | "update"> & {
  field: "createdAt" | "duration";
  label: string;
  className: string;
}) {
  const selected = (filters.sort ?? "createdAt") === field;
  const descending = filters.direction !== "asc";
  return (
    <th
      scope="col"
      className={className}
      aria-sort={selected ? (descending ? "descending" : "ascending") : "none"}
    >
      <button onClick={() => update({ sort: field, direction: selected && descending ? "asc" : "desc" })}>
        {label} <Glyph name={selected ? (descending ? "desc" : "asc") : "sort"} />
      </button>
    </th>
  );
}

export default function RunTable({ data, filters, update, highlighted, highlight, inspect }: Props) {
  const { page, pageSize, total, rows } = data;
  const first = (page - 1) * pageSize;
  const pages = Math.ceil(total / pageSize);
  return (
    <>
      <table className="rh-table" aria-label="Run history">
        <thead>
          <tr>
            <th scope="col" className="rh-state-col">
              Status
            </th>
            <th scope="col" className="rh-id-col">
              Run ID
            </th>
            <th scope="col">Flow</th>
            <th scope="col" className="rh-env-col">
              Environment
            </th>
            <th scope="col" className="rh-runner-col">
              Runner
            </th>
            <th scope="col" className="rh-steps-col">
              Steps
            </th>
            <SortHeader
              className="rh-duration-col"
              field="duration"
              label="Duration"
              filters={filters}
              update={update}
            />
            <SortHeader
              className="rh-time-col"
              field="createdAt"
              label="Created (UTC)"
              filters={filters}
              update={update}
            />
            <th className="rh-arrow-col" aria-label="Details" />
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const info = [
              row.suite?.name,
              row.triggerSource === "schedule" ? "Scheduled" : null,
              row.triggerSource === "import" ? row.flow?.source || "Imported" : null,
            ]
              .filter(Boolean)
              .join(" · ");
            const runner =
              row.executionMode === "external"
                ? "external"
                : row.executionMode === "private"
                  ? "private"
                  : "cloud";
            const short = shortId(row.id);
            const name = flowName(row);
            const steps = row._count?.stepResults ?? 0;
            return (
              <tr
                key={row.id}
                data-status={row.status}
                data-highlight={highlighted === row.id}
                onMouseEnter={() => highlight(row.id)}
                onMouseLeave={() => highlight()}
                onClick={(event) => {
                  if (window.getSelection()?.toString()) return;
                  event.currentTarget.querySelector("button")?.focus({ preventScroll: true });
                  inspect(row);
                }}
              >
                <td>
                  <RunStatus status={row.status} />
                </td>
                <td className="rh-id-col rh-mono" title={row.id}>
                  {short}
                </td>
                <td>
                  <button
                    className="rh-flow"
                    title={name}
                    aria-label={`Inspect ${name} ${short}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      inspect(row);
                    }}
                  >
                    {name}
                  </button>
                  <ProjectBadge id={row.flow?.projectId} />
                  {info && (
                    <span className="rh-sub rh-flow-extra" title={info}>
                      {info}
                    </span>
                  )}
                  <span className="rh-sub rh-mobile-meta">
                    <span className="rh-mono">{short}</span> {row.environment}
                    {row.duration !== null && " · " + duration(row.duration)}
                  </span>
                </td>
                <td className="rh-env-col" title={row.environment}>
                  {row.environment}
                </td>
                <td className="rh-runner-col">
                  <span className="rh-inline">
                    <Glyph name={runner} />
                    {titleCase(row.executionMode)}
                  </span>
                  {row.privateLocation?.name && (
                    <span className="rh-sub" title={row.privateLocation.name}>
                      {row.privateLocation.name}
                    </span>
                  )}
                </td>
                <td className="rh-steps-col">{!steps && row.status === "pending" ? "—" : steps}</td>
                <td className="rh-duration-col">{duration(row.duration)}</td>
                <td className="rh-time-col">
                  <Created value={row.createdAt} />
                </td>
                <td className="rh-arrow-col">
                  <Icon name="next" />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {total > 0 && (
        <footer className="rh-line rh-foot">
          <span role="status">
            {pages > 1 ? first + 1 + "–" + (first + rows.length) + " of " : ""}
            {total.toLocaleString()} {total === 1 ? "run" : "runs"}
          </span>
          {pages > 1 && (
            <div className="rh-inline">
              <button className="rh-control" disabled={page <= 1} onClick={() => update({ page: page - 1 })}>
                Previous
              </button>
              <span>
                {page} / {pages}
              </span>
              <button className="rh-control" disabled={page >= pages} onClick={() => update({ page: page + 1 })}>
                Next
              </button>
            </div>
          )}
        </footer>
      )}
    </>
  );
}
