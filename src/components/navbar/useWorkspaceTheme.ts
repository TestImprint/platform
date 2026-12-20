import { useEffect, useState, useSyncExternalStore } from "react";

export type WorkspaceTheme = "dark" | "light" | "system";

const systemQuery = "(prefers-color-scheme: dark)";

function subscribeSystem(notify: () => void) {
  const media = window.matchMedia(systemQuery);
  media.addEventListener("change", notify);
  return () => media.removeEventListener("change", notify);
}

function readTheme(key: string): WorkspaceTheme {
  try {
    const value = localStorage.getItem(key);
    if (value === "light" || value === "system") return value;
  } catch {
    // Storage can be disabled. The current tab can still change appearance.
  }
  return "dark";
}

/** Keep dashboard appearance per account on this browser, separate from public pages. */
export function useWorkspaceTheme(userId: string) {
  const key = `testimprint:workspace-theme:${userId}`;
  const [preference, setPreference] = useState(() => ({ key, value: readTheme(key) }));
  const theme = preference.key === key ? preference.value : readTheme(key);
  const prefersDark = useSyncExternalStore(
    subscribeSystem,
    () => window.matchMedia(systemQuery).matches,
    () => true,
  );
  const resolved = theme === "system" ? (prefersDark ? "dark" : "light") : theme;

  useEffect(() => {
    function sync(event: StorageEvent) {
      if (event.key === key || event.key === null) setPreference({ key, value: readTheme(key) });
    }
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [key]);

  function setTheme(value: WorkspaceTheme) {
    setPreference({ key, value });
    try {
      localStorage.setItem(key, value);
    } catch {
      // Keep the in-memory setting until the dashboard unmounts.
    }
  }

  return { theme, resolved, setTheme } as const;
}
