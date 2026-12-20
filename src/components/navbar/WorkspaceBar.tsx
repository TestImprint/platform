import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type MouseEvent,
} from "react";
import { Link, useLocation } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { platformSource } from "@/lib/platform-source";
import { can } from "@/lib/permissions";
import type { ActiveWorkspace } from "@/lib/auth";
import type { AIStatus } from "@/lib/ai-settings";
import { fetchJson } from "@/lib/fetch-json";
import GlobalCommand from "../platform-lab/GlobalCommand";
import Icon from "./Icon";
import { AppUpdateNotice, useAppUpdate } from "./AppUpdate";
import QuickCreate from "./QuickCreate";
import { useDestinations, useStoredList } from "./navigation";
import type { WorkspaceTheme } from "./useWorkspaceTheme";
import "./navbar.css";

const Assistant = lazy(() => import("./NavbarAssistant"));
const ApiTest = lazy(() => import("../ApiFlowCreateDialog"));
type Panel = "runs" | "notifications" | "library" | "help" | "new" | "keys";
type Modal = "ai" | "test-cases" | "suites" | "api";
type Activity = {
  running: number;
  queued: number;
  runs: {
    id: string;
    href: string;
    title: string;
    status: string;
    completed: number;
    total: number;
  }[];
};
type Notice = {
  id: string;
  kind: string;
  title: string;
  detail: string;
  createdAt: string;
  href: string;
};
const noticeKey = (n: Notice) => n.id + ":" + n.createdAt;
type Props = {
  hosted?: boolean;
  workspace: ActiveWorkspace;
  scope: string;
  compact: boolean;
  admin: boolean;
  theme: WorkspaceTheme;
  setTheme: (value: WorkspaceTheme) => void;
  focusMode: boolean;
  onFocusMode: () => void;
  onTour: () => void;
};

function Destination({
  href,
  children,
  onClick,
}: {
  href: string;
  children: ReactNode;
  onClick: () => void;
}) {
  const [path, query] = href.split("?");
  return (
    <Link
      className="ti-option"
      to={path}
      search={Object.fromEntries(new URLSearchParams(query))}
      onClick={onClick}
    >
      {children}
    </Link>
  );
}
function ErrorRow({ retry }: { retry: () => void }) {
  return (
    <p role="alert" className="ti-message">
      Couldn’t refresh. <button onClick={retry}>Try again</button>
    </p>
  );
}

export default function WorkspaceBar({
  hosted,
  workspace,
  scope,
  compact,
  admin,
  theme,
  setTheme,
  focusMode,
  onFocusMode,
  onTour,
}: Props) {
  const [panel, setPanel] = useState<Panel>();
  const [modal, setModal] = useState<Modal>();
  const update = useAppUpdate();
  const popup = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const location = useLocation({ select: (l) => l.href });
  const nav = useDestinations(scope, workspace.id, panel === "library", admin);
  const read = useStoredList(scope + ":read", 100);
  const writesCases = can(workspace, "cases:write"),
    writesTests = can(workspace, "flows:write"),
    writesSuites = can(workspace, "suites:write");
  const allowCreate = writesCases || writesTests || writesSuites;
  const headers = { "X-Workspace": workspace.id };
  const aiStatus = useQuery({
    queryKey: ["ai-status", workspace.id],
    enabled: !!hosted && writesCases,
    queryFn: ({ signal }) => fetchJson<AIStatus>("/api/ai/status", { signal, headers, cache: "no-store" }),
    retry: false,
  });
  const pilot = hosted && aiStatus.data?.pilot?.workspaceId === workspace.id ? aiStatus.data.pilot : undefined;
  const ai = hosted ? writesCases && !!pilot : writesCases || can(workspace, "runs:review");
  const activity = useQuery({
    queryKey: ["navbar", scope, "notifications", workspace.permissions],
    queryFn: ({ signal }) =>
      fetchJson<Activity & { notifications: Notice[] }>(
        "/api/navbar/activity",
        { signal, headers },
      ),
    refetchInterval: 60000,
    staleTime: 15000,
    retry: 1,
  });
  const live = useQuery({
    queryKey: ["navbar", scope, "runs"],
    queryFn: ({ signal }) =>
      fetchJson<Activity>("/api/navbar/activity?runsOnly=1", {
        signal,
        headers,
      }),
    enabled: !!activity.data || activity.isError,
    refetchInterval: panel === "runs" ? 5000 : 15000,
    staleTime: 10000,
    retry: 1,
  });
  const stats =
    live.dataUpdatedAt > activity.dataUpdatedAt ? live.data : activity.data;
  const notices = activity.isError ? [] : (activity.data?.notifications ?? []);
  const unread = notices.filter((n) => !read.items.includes(noticeKey(n)));
  const active = stats ? stats.running + stats.queued : 0;
  const runStatus =
    live.isError || !stats
      ? live.isError || activity.isError
        ? "Runs unavailable"
        : "Checking runs"
      : active
        ? [
            stats.running && stats.running + " running",
            stats.queued && stats.queued + " queued",
          ]
            .filter(Boolean)
            .join(" · ")
        : "No active runs";
  function close(restore = true) {
    setPanel(undefined);
    if (restore) trigger.current?.focus({ preventScroll: true });
  }
  function toggle(event: MouseEvent<HTMLButtonElement>, name: Panel) {
    update.clearMessage();
    trigger.current = event.currentTarget;
    if (panel === name) {
      close();
      return;
    }
    setPanel(name);
    if (name === "runs") void live.refetch();
    if (name === "notifications") void activity.refetch();
  }
  function show(which: Modal) {
    close();
    setModal(which);
  }
  useEffect(() => {
    setPanel(undefined);
    setModal(undefined);
  }, [location]);
  useLayoutEffect(() => {
    if (!panel || !popup.current || !trigger.current) return;
    const menu = popup.current,
      source = trigger.current;
    function position() {
      const right = source.getBoundingClientRect().right;
      const container = menu.parentElement!.getBoundingClientRect();
      menu.style.right =
        Math.max(
          0,
          Math.min(
            container.right - right,
            container.right - menu.offsetWidth - 10,
          ),
        ) + "px";
    }
    const away = (e: Event) => {
      if (
        e.target instanceof Node &&
        !menu.contains(e.target) &&
        !source.contains(e.target)
      )
        setPanel(undefined);
    };
    const dismiss = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close();
      }
    };
    position();
    Array.from(
      menu.querySelectorAll<HTMLElement>("button:not(:disabled),a[href]"),
    )
      .find((n) => n.getClientRects().length)
      ?.focus({ preventScroll: true });
    document.addEventListener("pointerdown", away);
    document.addEventListener("focusin", away);
    document.addEventListener("keydown", dismiss);
    window.addEventListener("resize", position);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("focusin", away);
      document.removeEventListener("keydown", dismiss);
      window.removeEventListener("resize", position);
    };
  }, [panel]);
  const exit = () => close(false);
  function control(
    name: Panel,
    title: string,
    children: ReactNode,
    extra = "",
  ) {
    return (
      <button
        type="button"
        className={"ti-control " + extra}
        title={title}
        aria-label={title}
        aria-expanded={panel === name}
        onClick={(e) => toggle(e, name)}
      >
        {children}
      </button>
    );
  }
  const assistantButton = (extra: string) => (
    <button
      className={extra}
      aria-label="AI assistant"
      title="AI assistant"
      onClick={(e) => {
        if (!panel) trigger.current = e.currentTarget;
        show("ai");
      }}
    >
      <Icon name="ai" />
      <span>AI assistant</span>
    </button>
  );
  const focusLabel = focusMode ? "Exit focus mode" : "Focus mode";
  function favorites() {
    const full = !nav.pinned && nav.favorites.items.length >= 16;
    function row(k: string, pinned: boolean) {
      const entry = nav.entry(k);
      if (!entry && (!pinned || nav.loading || nav.error)) return null;
      return (
        <div className="ti-line" key={k}>
          {entry ? (
            <Destination href={entry.href} onClick={exit}>
              <span>
                {entry.title}
                {entry.title !== entry.label && <small>{entry.label}</small>}
              </span>
            </Destination>
          ) : (
            <span className="ti-message">Unavailable item</span>
          )}
          {pinned && (
            <button
              className="ti-control"
              aria-label={"Remove " + (entry?.title ?? "unavailable item")}
              onClick={() => nav.toggle(k)}
            >
              <Icon name="close" />
            </button>
          )}
        </div>
      );
    }
    return (
      <>
        <button
          className="ti-option"
          disabled={!nav.ready || full}
          onClick={() => nav.toggle(nav.key)}
        >
          <Icon name="star" filled={nav.pinned} />
          {nav.pinned
            ? "Remove this favorite"
            : full
              ? "Remove a favorite to add another"
              : "Add this page to favorites"}
        </button>
        <h3>Favorites</h3>
        {nav.loading && <p className="ti-message">Getting titles…</p>}
        {nav.error && <ErrorRow retry={() => void nav.retry()} />}
        {!nav.favorites.items.length && (
          <p className="ti-message">
            Pin a page, test, suite or saved view here.
          </p>
        )}
        {nav.favorites.items.map((k) => row(k, true))}
        <div className="ti-line">
          <h3>Recently opened</h3>
          {!!nav.recent.items.length && (
            <button className="ti-action" onClick={() => nav.recent.save([])}>
              Clear history
            </button>
          )}
        </div>
        {nav.recent.items
          .filter((k) => k !== nav.key)
          .map((k) => row(k, false))}
        {!nav.recent.items.some((k) => k !== nav.key && nav.entry(k)) &&
          !nav.loading && <p className="ti-message">No other recent pages.</p>}
      </>
    );
  }
  function content() {
    switch (panel) {
      case "library":
        return favorites();
      case "runs":
        return (
          <>
            <h3>Active runs</h3>
            {live.isError ? (
              <ErrorRow retry={() => void live.refetch()} />
            ) : !stats ? (
              <p className="ti-message">Checking runs…</p>
            ) : (
              <>
                <p className="ti-message">
                  {stats.running} running · {stats.queued} queued
                </p>
                {stats.runs.map((r) => (
                  <Destination key={r.id} href={r.href} onClick={exit}>
                    <i className={"ti-dot " + r.status} />
                    <span>{r.title}</span>
                    <small>
                      {r.status === "queued"
                        ? "Queued"
                        : r.total
                          ? r.completed + " of " + r.total
                          : "Running"}
                    </small>
                  </Destination>
                ))}
              </>
            )}
            <Destination href="/dashboard/runs" onClick={exit}>
              <Icon name="run" />
              View all runs
            </Destination>
          </>
        );
      case "notifications":
        return (
          <>
            <div className="ti-line">
              <h3>Notifications</h3>
              {!!unread.length && (
                <button
                  className="ti-action"
                  onClick={() =>
                    read.save([...notices.map(noticeKey), ...read.items])
                  }
                >
                  Mark all as read
                </button>
              )}
            </div>
            {activity.isError ? (
              <ErrorRow retry={() => void activity.refetch()} />
            ) : activity.isPending ? (
              <p className="ti-message">Loading notifications…</p>
            ) : !notices.length ? (
              <p className="ti-message">No recent notifications.</p>
            ) : (
              notices.map((n) => (
                <Destination
                  key={noticeKey(n)}
                  href={n.href}
                  onClick={() => {
                    read.save([noticeKey(n), ...read.items]);
                    exit();
                  }}
                >
                  <i
                    aria-label={
                      read.items.includes(noticeKey(n)) ? "Read" : "Unread"
                    }
                    className={
                      "ti-dot " +
                      (read.items.includes(noticeKey(n)) ? "read" : "unread")
                    }
                  />
                  <span>
                    <small>{n.detail}</small>
                    {n.title}
                    <small>
                      {new Date(n.createdAt).toLocaleString(undefined, {
                        dateStyle: "medium",
                        timeStyle: "short",
                      })}
                    </small>
                  </span>
                </Destination>
              ))
            )}
          </>
        );
      case "new":
        return (
          <>
            <h3>Create in {workspace.name}</h3>
            {writesCases && (
              <button className="ti-option" onClick={() => show("test-cases")}>
                <Icon name="case" />
                Test case
              </button>
            )}
            {writesTests && (
              <>
                <button className="ti-option" onClick={() => show("api")}>
                  <Icon name="api" />
                  API test
                </button>
                {hosted ? <Destination href="/dashboard/flows" onClick={exit}>
                  <Icon name="run" />
                  Browser test
                </Destination> : <Destination href="/dashboard/cloud-recorder" onClick={exit}>
                  <Icon name="record" />
                  Browser recording
                </Destination>}
              </>
            )}
            {writesSuites && (
              <button className="ti-option" onClick={() => show("suites")}>
                <Icon name="suite" />
                Suite
              </button>
            )}
          </>
        );
      case "keys":
        return (
          <>
            <h3>Keyboard shortcuts</h3>
            <p className="ti-message">⌘ K or Ctrl K · Search workspace</p>
            <p className="ti-message">↑ ↓ · Move through a menu or results</p>
            <p className="ti-message">Enter · Open selection</p>
            <p className="ti-message">Esc · Close menu or search</p>
            <button className="ti-option" onClick={() => setPanel("help")}>
              Back to help
            </button>
          </>
        );
      case "help":
        return (
          <>
            <div className="ti-more-library">
              <button className="ti-option" onClick={() => setPanel("library")}>
                <Icon name="star" />
                Favorites and recent
              </button>
            </div>
            {ai && assistantButton("ti-option ti-more-ai")}
            <h3>Appearance</h3>
            <div role="group" aria-label="Theme" className="ti-theme">
              {(["light", "dark", "system"] as const).map((value) => (
                <button
                  key={value}
                  aria-pressed={theme === value}
                  onClick={() => setTheme(value)}
                >
                  {value[0].toUpperCase() + value.slice(1)}
                </button>
              ))}
            </div>
            <button
              className="ti-option ti-desktop"
              aria-pressed={focusMode}
              onClick={() => {
                close();
                onFocusMode();
              }}
            >
              <Icon name="focus" />
              {focusLabel}
            </button>
            <h3>Help</h3>
            <button
              className="ti-option"
              onClick={() => {
                close();
                onTour();
              }}
            >
              <Icon name="tour" />
              Take a tour
            </button>
            <a href="/docs" className="ti-option" onClick={exit}>
              <Icon name="doc" />
              Documentation
            </a>
            <a href={platformSource} className="ti-option" target="_blank" rel="noreferrer" onClick={exit}>
              <Icon name="external" />
              TestImprint source code
            </a>
            <button className="ti-option" onClick={() => setPanel("keys")}>
              <Icon name="keyboard" />
              Keyboard shortcuts
            </button>
            {update.enabled && (
              <>
                <button
                  type="button"
                  className="ti-option"
                  disabled={update.refreshing}
                  onClick={async (event) => {
                    const button = event.currentTarget;
                    if ((await update.check("manual")) && button.isConnected)
                      close();
                  }}
                >
                  <Icon name="refresh" />
                  Check for updates
                </button>
                {update.message && (
                  <p role="status" className="ti-message">
                    {update.message}
                  </p>
                )}
              </>
            )}
          </>
        );
    }
  }
  return (
    <>
      <header
        className={
          "workspace-search-bar ti-header " + (compact ? "ti-compact" : "")
        }
        aria-label="Workspace tools"
      >
        <div className="ti-toolbar">
          <nav aria-label="Breadcrumb" className="ti-breadcrumb">
            <Link to="/dashboard" className="ti-root" title={workspace.name}>
              <span>{workspace.name}</span>
              <Icon name="next" />
            </Link>
            {nav.parent && (
              <Link className="ti-parent" to={nav.parent.href}>
                {nav.parent.label}
                <Icon name="next" />
              </Link>
            )}
            <strong aria-current="page" title={nav.item?.title}>
              {nav.title}
            </strong>
          </nav>
          <GlobalCommand scope={scope} workspaceId={workspace.id} />
          <div className="ti-buttons">
            {control(
              "runs",
              "Active runs · " + runStatus,
              <>
                <i
                  className={
                    "ti-dot " +
                    (!stats || live.isError
                      ? "read"
                      : stats.running
                        ? "running"
                        : stats.queued
                          ? "queued"
                          : "read")
                  }
                />
                <span className="ti-wide">{runStatus}</span>
                <span className="ti-short">
                  {stats && !live.isError ? active : "–"}
                </span>
              </>,
              "ti-run",
            )}
            {control(
              "library",
              "Favorites and recent",
              <Icon name="star" filled={nav.pinned} />,
              "ti-library",
            )}
            {control(
              "notifications",
              "Notifications" +
                (unread.length ? ", " + unread.length + " unread" : ""),
              <>
                <Icon name="bell" />
                {!!unread.length && <sup>{unread.length}</sup>}
              </>,
            )}
            {ai && assistantButton("ti-control ti-ai")}
            {allowCreate &&
              control(
                "new",
                "New",
                <>
                  <Icon name="plus" />
                  <span>New</span>
                  <Icon name="down" />
                </>,
                "ti-primary",
              )}
            {focusMode && (
              <button
                aria-label="Exit focus mode"
                title="Exit focus mode"
                className="ti-control ti-desktop"
                onClick={onFocusMode}
              >
                <Icon name="focus" />
              </button>
            )}
            {control("help", "Help and preferences", <Icon name="help" />)}
          </div>
          {panel && (
            <div
              key={panel}
              className={"ti-popup ti-" + panel + "-popup"}
              ref={popup}
              role="region"
              aria-label="Workspace menu"
              onKeyDown={(e) => {
                if (!["ArrowUp", "ArrowDown"].includes(e.key)) return;
                const choices = Array.from(
                  e.currentTarget.querySelectorAll<HTMLElement>(
                    "button:not(:disabled),a[href]",
                  ),
                ).filter((n) => n.getClientRects().length);
                e.preventDefault();
                const i = choices.indexOf(
                  document.activeElement as HTMLElement,
                );
                choices[
                  (i + (e.key === "ArrowUp" ? -1 : 1) + choices.length) %
                    choices.length
                ]?.focus();
              }}
            >
              {content()}
            </div>
          )}
        </div>
      </header>
      <AppUpdateNotice update={update} />
      <Suspense
        fallback={
          <p role="status" className="p-3">
            Opening…
          </p>
        }
      >
        {modal === "ai" && ai && (
          <Assistant pilot={pilot} onClose={() => setModal(undefined)} />
        )}
        {modal === "api" && writesTests && (
          <ApiTest
            workspaceId={workspace.id}
            onClose={() => setModal(undefined)}
          />
        )}
        {((modal === "test-cases" && writesCases) ||
          (modal === "suites" && writesSuites)) && (
          <QuickCreate
            kind={modal}
            workspaceId={workspace.id}
            onClose={() => setModal(undefined)}
          />
        )}
      </Suspense>
    </>
  );
}
