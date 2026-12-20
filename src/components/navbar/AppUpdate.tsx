import { useCallback, useEffect, useRef, useState } from "react";
import Icon from "./Icon";

const checkInterval = 2 * 60_000;
const reminderDelay = 30 * 60_000;
const reminderKey = "testimprint:update-reminder";

type Reminder = { build: string; until: number };
type Reason = "background" | "manual" | "refresh";

// Track the original shell, not lazy chunks added as the user navigates.
// CSS-only deployments can leave the module URL unchanged.
function buildOf(doc: Document) {
  const script = doc
    .querySelector('script[type="module"][src^="/assets/index-"]')
    ?.getAttribute("src");
  const style = doc
    .querySelector('link[rel="stylesheet"][href^="/assets/index-"]')
    ?.getAttribute("href");
  if (
    !doc.getElementById("root") ||
    !script ||
    !style ||
    !/^\/assets\/index-[\w-]+\.js$/.test(script) ||
    !/^\/assets\/index-[\w-]+\.css$/.test(style)
  )
    return null;
  return script + "|" + style;
}

async function deployedBuild(signal: AbortSignal) {
  const response = await fetch("/index.html?check=update", {
    signal,
    cache: "no-store",
    redirect: "error",
    referrerPolicy: "no-referrer",
    headers: { Accept: "text/html" },
  });
  if (
    response.status !== 200 ||
    !/^text\/html\b/i.test(response.headers.get("content-type") ?? "")
  )
    return null;
  return buildOf(
    new DOMParser().parseFromString(await response.text(), "text/html"),
  );
}

function reminder(): Reminder | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(reminderKey) ?? "null");
    if (
      typeof saved?.build === "string" &&
      Number.isFinite(saved.until) &&
      saved.until > Date.now()
    )
      return saved;
  } catch {
    /* Storage is optional in private tabs. */
  }
  return null;
}

export function useAppUpdate() {
  const [loaded] = useState(() => buildOf(document));
  const [available, setAvailable] = useState<string>();
  const [message, setMessage] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState(false);
  const later = useRef<Reminder | null>(null);
  const request = useRef<AbortController | null>(null);
  const lastCheck = useRef(-Infinity);

  const check = useCallback(
    async (reason: Reason) => {
      if (!loaded) return false;
      if (
        reason === "background" &&
        (document.hidden ||
          request.current ||
          Date.now() - lastCheck.current < 5000)
      )
        return false;
      // User actions take precedence over a slower automatic check.
      request.current?.abort();
      const controller = new AbortController();
      request.current = controller;
      lastCheck.current = Date.now();
      const timer = window.setTimeout(() => controller.abort(), 10_000);
      if (reason === "manual") setMessage("Checking for updates…");
      if (reason === "refresh") {
        setRefreshing(true);
        setRefreshError(false);
      }
      const next = await deployedBuild(controller.signal).catch(() => null);
      window.clearTimeout(timer);
      if (request.current !== controller) return false;
      request.current = null;
      setRefreshing(false);

      if (!next) {
        if (reason === "manual") setMessage("Couldn’t check for updates.");
        if (reason === "refresh") setRefreshError(true);
        return false;
      }
      if (next === loaded) {
        setAvailable(undefined);
        setRefreshError(false);
        if (reason === "manual") setMessage("You’re up to date.");
        return false;
      }
      if (reason === "refresh") {
        // Only a deliberate click may navigate. Keep the full URL and any beforeunload guard.
        window.location.reload();
        return true;
      }
      const deferred = later.current;
      if (
        reason === "background" &&
        deferred?.build === next &&
        deferred.until > Date.now()
      ) {
        setAvailable(undefined);
        return false;
      }
      if (reason === "manual") {
        later.current = null;
        try {
          sessionStorage.removeItem(reminderKey);
        } catch {
          /* In-memory only. */
        }
      }
      setMessage("");
      setAvailable(next);
      return true;
    },
    [loaded],
  );

  useEffect(() => {
    if (!loaded) return;
    later.current = reminder();
    const poll = () => void check("background");
    const start = window.setTimeout(poll, 0);
    const interval = window.setInterval(poll, checkInterval);
    document.addEventListener("visibilitychange", poll);
    window.addEventListener("focus", poll);
    window.addEventListener("online", poll);
    window.addEventListener("pageshow", poll);
    return () => {
      window.clearTimeout(start);
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", poll);
      window.removeEventListener("focus", poll);
      window.removeEventListener("online", poll);
      window.removeEventListener("pageshow", poll);
      request.current?.abort();
      request.current = null;
      lastCheck.current = -Infinity;
    };
  }, [check, loaded]);

  function postpone() {
    if (!available) return;
    later.current = { build: available, until: Date.now() + reminderDelay };
    try {
      sessionStorage.setItem(reminderKey, JSON.stringify(later.current));
    } catch {
      /* In-memory only. */
    }
    setAvailable(undefined);
    setRefreshError(false);
  }

  return {
    enabled: !!loaded,
    available,
    check,
    message,
    refreshing,
    refreshError,
    postpone,
    clearMessage: () => setMessage(""),
  };
}

export function AppUpdateNotice({
  update,
}: {
  update: ReturnType<typeof useAppUpdate>;
}) {
  return (
    <div aria-live="polite" aria-atomic="true">
      {update.available && (
        <section
          className="ti-update"
          aria-label="App update"
          onKeyDown={(event) => {
            if (event.key === "Escape" && !update.refreshing) update.postpone();
          }}
        >
          <div className="ti-update-icon">
            <Icon name="refresh" />
          </div>
          <div>
            <h2 className="font-display text-lg font-semibold leading-tight">
              A new version is ready
            </h2>
            <p>
              Save your work before refreshing TestImprint. You’ll return to
              this page.
            </p>
            {update.refreshError && (
              <p role="alert">
                Couldn’t reach the latest version. Try again when you’re
                connected.
              </p>
            )}
          </div>
          <div className="ti-update-actions">
            <button
              type="button"
              className="ti-control"
              disabled={update.refreshing}
              onClick={update.postpone}
              title="Remind me in 30 minutes"
            >
              Remind me later
            </button>
            <button
              type="button"
              className="ti-control ti-primary"
              disabled={update.refreshing}
              onClick={() => void update.check("refresh")}
            >
              {update.refreshing ? "Checking…" : "Refresh now"}
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
