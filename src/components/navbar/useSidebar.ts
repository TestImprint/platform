import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

const desktopQuery = "(min-width: 1024px)";

function subscribeDesktop(notify: () => void) {
  const media = matchMedia(desktopQuery);
  media.addEventListener("change", notify);
  return () => media.removeEventListener("change", notify);
}

function readPreference(key: string) {
  try {
    return localStorage.getItem(key) === "collapsed";
  } catch {
    return false;
  }
}

// Sidebar width is a local display preference independent of Full / Compact view.
export function useSidebarMode(account: string, touring: boolean) {
  const desktop = useSyncExternalStore(subscribeDesktop, () => matchMedia(desktopQuery).matches, () => false);
  const key = "testimprint:sidebar:" + account;
  const [preference, setPreference] = useState(() => ({ key, collapsed: readPreference(key) }));
  const collapsed = desktop && !touring && (preference.key === key ? preference.collapsed : readPreference(key));

  function toggle() {
    setPreference({ key, collapsed: !collapsed });
    try {
      localStorage.setItem(key, collapsed ? "expanded" : "collapsed");
    } catch {
      // Keep the preference for this session if browser storage is disabled.
    }
  }

  return { collapsed, toggle, desktop };
}

// Keep disclosures next to their trigger in tab order, even in the scrolling rail.
export function useSidebarMenu(flyout: boolean) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  // A desktop flyout should never reopen inside the phone drawer or the tour.
  useEffect(() => setOpen(false), [flyout]);

  useLayoutEffect(() => {
    if (!open || !flyout || !trigger.current || !panel.current) return;
    const button = trigger.current;
    const menu = panel.current;
    const nav = button.closest("nav");
    function place() {
      const top = button.getBoundingClientRect().top;
      menu.style.top = Math.max(8, Math.min(top - 4, window.innerHeight - menu.offsetHeight - 8)) + "px";
    }
    place();
    const observer = new ResizeObserver(place);
    observer.observe(menu);
    nav?.addEventListener("scroll", place);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      menu.style.removeProperty("top");
      nav?.removeEventListener("scroll", place);
      window.removeEventListener("resize", place);
    };
  }, [open, flyout]);

  useEffect(() => {
    if (!open) return;
    function dismiss(event: Event) {
      const target = event.target as Node;
      if (!trigger.current?.contains(target) && !panel.current?.contains(target)) setOpen(false);
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setOpen(false);
      trigger.current?.focus();
    }
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
      document.removeEventListener("keydown", escape, true);
    };
  }, [open]);

  return { open, setOpen, trigger, panel };
}
