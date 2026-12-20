import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ActiveWorkspace } from "@/lib/auth";
import { can } from "@/lib/permissions";
import type { Team, Reports } from "@/lib/team-studio";
import {
  Summary,
  btn,
  primary,
  field,
  panel,
  heading,
  muted,
  row,
  useAction,
  request,
} from "./shared";

export default function ReleaseReports({
  workspace,
  team,
}: {
  workspace: ActiveWorkspace;
  team: Team;
}) {
  const [id, select] = useState(team.releases[0]?.id);
  if (!id)
    return (
      <section className={panel}>
        <p>
          Create a release and add a test plan to see readiness and schedule
          reports.
        </p>
        <a className={btn} href="/dashboard/releases">
          Open releases →
        </a>
      </section>
    );
  return (
    <div className="space-y-5">
      <div className={row}>
        <select
          className={field + " sm:w-80"}
          aria-label="Release"
          value={id}
          onChange={(e) => select(e.target.value)}
        >
          {team.releases.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name} · {r.status}
            </option>
          ))}
        </select>
        <a className={btn} href={"/dashboard/releases/" + id}>
          Open release →
        </a>
      </div>
      <Report key={id} workspace={workspace} releaseId={id} />
    </div>
  );
}

function Report({
  workspace,
  releaseId,
}: {
  workspace: ActiveWorkspace;
  releaseId: string;
}) {
  const query = useQuery({
    queryKey: ["studio-score", workspace.id, releaseId],
    queryFn: () =>
      request<Reports>(workspace.id, "team-studio/score/" + releaseId),
  });
  const { perform, notice, busy } = useAction(() =>
    query.refetch({ throwOnError: true }),
  );
  const [token, setToken] = useState(""),
    [copied, setCopied] = useState(false);
  const manage =
    can(workspace, "integrations:manage") && can(workspace, "schedules:manage");
  const share = can(workspace, "runs:share");
  const data = query.data;
  if (query.error) return <p role="alert">{query.error.message}</p>;
  if (!data) return <p>Checking the release…</p>;
  const { card, gaps, plans, items, destinations, reviews } = data;
  return (
    <div className="grid gap-5 xl:grid-cols-3">
      <div className="min-w-0 space-y-4 xl:col-span-2">
        <Summary card={card} />
        <section className={panel}>
          <h2 className={heading}>Test plans</h2>
          {plans.map((p) => (
            <a
              key={p.id}
              href={"/dashboard/test-plans/" + p.id}
              className={
                row +
                " justify-between border-t border-white/10 pt-3 hover:text-cyan-300"
              }
            >
              <span className="break-words">{p.name}</span>
              <span>
                {p.passed} / {p.total} passed →
              </span>
            </a>
          ))}
          {!plans.length && <p>No active or draft plans to evaluate.</p>}
        </section>
        <section className={panel}>
          <h2 className={heading}>Coverage gaps</h2>
          {gaps.map((g) => (
            <div key={g.id} className={row + " justify-between"}>
              <span>
                {g.key} · {g.title}
              </span>
              <span className="text-amber-300">{g.status}</span>
            </div>
          ))}
          {!gaps.length && (
            <p>
              {card.requirements
                ? "All requirements have passing coverage."
                : "No active requirements linked."}
            </p>
          )}
          <a
            className="inline-block text-cyan-300"
            href="/dashboard/requirements"
          >
            Review requirements →
          </a>
        </section>
        <section className={panel}>
          <h2 className={heading}>Cases awaiting review</h2>
          {reviews.map((item) => (
            <a
              key={item.id}
              className="block break-words text-cyan-300"
              href={"/dashboard/test-cases/" + item.id}
            >
              {item.title} →
            </a>
          ))}
          {!reviews.length && (
            <p>No outstanding case reviews in these plans.</p>
          )}
        </section>
      </div>
      <aside className="min-w-0 space-y-4">
        {notice}
        {share && (
          <section className={panel}>
            <h2 className={heading}>Stakeholder link</h2>
            <p>
              Anyone with the link can read a snapshot of the release name, time
              and summary counts. Later changes stay private.
            </p>
            <form
              className={row}
              onSubmit={(e) => {
                e.preventDefault();
                const days = Number(new FormData(e.currentTarget).get("days"));
                void perform(async () => {
                  const link = await request<{ id: string; token: string }>(
                    workspace.id,
                    "team-studio/share",
                    { releaseId, days },
                  );
                  setToken(
                    window.location.origin +
                      "/brief#" +
                      link.id +
                      "." +
                      link.token,
                  );
                  setCopied(false);
                });
              }}
            >
              <select
                aria-label="Link lifetime"
                name="days"
                className={btn + " bg-obsidian"}
                defaultValue="7"
              >
                <option value="1">1 day</option>
                <option value="7">7 days</option>
                <option value="30">30 days</option>
              </select>
              <button disabled={busy} className={primary}>
                Create link
              </button>
            </form>
            {token && (
              <div className="space-y-2">
                <label className={muted}>
                  Copy now. The URL is shown only once.
                  <input
                    readOnly
                    className={field}
                    value={token}
                    onFocus={(e) => e.target.select()}
                  />
                </label>
                <button
                  className={btn}
                  onClick={() =>
                    void perform(async () => {
                      await navigator.clipboard.writeText(token);
                      setCopied(true);
                    }, false)
                  }
                >
                  {copied ? "Copied" : "Copy link"}
                </button>
              </div>
            )}
          </section>
        )}
        {manage && (
          <section className={panel}>
            <h2 className={heading}>Scheduled delivery</h2>
            {!destinations.length ? (
              <p>
                Enable an email, Slack, Discord or webhook destination in{" "}
                <a
                  className="text-cyan-300"
                  href="/dashboard/settings?tab=integrations"
                >
                  Integrations
                </a>{" "}
                first.
              </p>
            ) : (
              <form
                className="space-y-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  const form = new FormData(e.currentTarget);
                  void perform(() =>
                    request(workspace.id, "team-studio/reports", {
                      releaseId,
                      target: form.get("target"),
                      days: Number(form.get("days")),
                      start: new Date(String(form.get("start"))).toISOString(),
                    }),
                  );
                }}
              >
                <label className="block">
                  Destination
                  <select name="target" className={field}>
                    {destinations.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name} · {d.type}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block">
                  First delivery in local time
                  <input
                    required
                    type="datetime-local"
                    name="start"
                    className={field}
                  />
                </label>
                <label className="block">
                  Repeat
                  <select className={field} name="days">
                    <option value="7">Weekly</option>
                    <option value="1">Daily</option>
                  </select>
                </label>
                <p className={muted}>
                  Sends refreshed counts at the same UTC time each day or week.
                </p>
                <button disabled={busy} className={primary}>
                  Schedule report
                </button>
              </form>
            )}
          </section>
        )}
        {(share || manage) && (
          <section className={panel}>
            <h2 className={heading}>Links and schedules</h2>
            {!items.length && (
              <p className={muted}>No links or schedules yet.</p>
            )}
            {items.map((item) => {
              const scheduled = !!item.data.days;
              const when = new Date(item.expiresAt);
              return (
                <div
                  className="space-y-1 border-t border-white/10 pt-3"
                  key={item.id}
                >
                  <p className="break-words font-medium text-white">
                    {item.name}
                  </p>
                  <p className={muted}>
                    {scheduled
                      ? (item.data.days === 1 ? "Daily" : "Weekly") +
                        " · " +
                        item.status
                      : when.getTime() < Date.now()
                        ? "Expired"
                        : "Expires"}{" "}
                    · {when.toLocaleString()}
                  </p>
                  {item.data.last && <p className={muted}>{item.data.last}</p>}
                  <button
                    className="py-1 text-xs font-semibold text-cyan-300"
                    disabled={busy}
                    onClick={() =>
                      void perform(async () => {
                        await request(workspace.id, "team-studio/revoke", {
                          id: item.id,
                        });
                        if (token.includes("#" + item.id + ".")) setToken("");
                      })
                    }
                  >
                    {scheduled ? "Cancel schedule" : "Revoke link"}
                  </button>
                </div>
              );
            })}
          </section>
        )}
        <button
          className={btn}
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
        >
          Refresh report
        </button>
      </aside>
    </div>
  );
}
