import { useEffect } from "react";
import { ErrorComponent, type ErrorComponentProps } from "@tanstack/react-router";

const assetFailure = /failed to fetch dynamically imported module|error loading dynamically imported module|importing a module script failed|unable to preload css|loading (?:css )?chunk .* failed/i;
const retryKey = "testimprint:asset-reload";

function entryPath(doc: Document) {
  const src = doc.querySelector<HTMLScriptElement>('script[type="module"][src]')?.getAttribute("src");
  return src?.startsWith("/assets/") ? src : null;
}

// Check on an actual failed route render, never on a speculative hover
// preload that might interrupt a recording or a draft on the current page.
async function refreshOutdatedTab(signal: AbortSignal) {
  const current = entryPath(document);
  if (!current) return;
  const response = await fetch("/index.html", { cache: "no-store", signal });
  if (!response.ok || !response.headers.get("content-type")?.startsWith("text/html")) return;
  const next = entryPath(new DOMParser().parseFromString(await response.text(), "text/html"));
  if (!next || next === current || signal.aborted) return;

  // A proxy serving inconsistent versions must not put the browser in a loop.
  const previous = Number(sessionStorage.getItem(retryKey));
  if (Date.now() - previous < 60_000) return;
  sessionStorage.setItem(retryKey, String(Date.now()));
  window.location.reload();
}

function AssetFailure() {
  useEffect(() => {
    const controller = new AbortController();
    // Offline clients and browsers without storage keep the manual controls.
    void refreshOutdatedTab(controller.signal).catch(() => undefined);
    return () => controller.abort();
  }, []);

  return (
    <main className="dark grid min-h-[60vh] place-items-center p-6 text-slate-200">
      <section role="alert" className="max-w-md rounded-2xl border border-white/10 bg-[#151a21] p-6">
        <h1 className="font-display text-xl font-semibold text-white">This page couldn’t load</h1>
        <p className="mt-2 text-sm leading-6 text-slate-300">A file is unavailable. Check your connection and reload to get the latest version.</p>
        <div className="mt-5 flex flex-wrap items-center gap-4">
          <button type="button" className="rounded-lg bg-cyan-400 px-4 py-2 text-sm font-semibold text-slate-950" onClick={() => window.location.reload()}>
            Reload page
          </button>
          <a href="/dashboard" className="text-sm text-cyan-300 hover:underline">Back to dashboard</a>
        </div>
      </section>
    </main>
  );
}

export default function RouteLoadError(props: ErrorComponentProps) {
  if (props.error instanceof Error && assetFailure.test(props.error.message)) return <AssetFailure />;
  return <ErrorComponent {...props} />;
}
