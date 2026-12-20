import { can } from "@/lib/permissions";
import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  addonManifestSchema, builtInAddons, MAX_ADDON_BYTES,
  type AddonManifest, type InstalledAddon,
} from "@/lib/addons";
import { addonDetails, AddonTitle, Configure, RuleSummary, Sample } from "./AddonRules";
import type { ActiveWorkspace } from "@/lib/auth";
import { fetchJson } from "@/lib/fetch-json";

const api = "/api/addons";
const panel = "min-w-0 rounded-xl border border-white/10 bg-[#171c24] p-4 sm:p-5";
const button = "inline-flex min-h-10 items-center justify-center gap-2 rounded-lg px-3.5 py-2 text-sm! font-medium! transition-colors disabled:cursor-not-allowed disabled:opacity-45";
const primary = button + " bg-cyan-300 text-slate-950 hover:bg-cyan-200";
const secondary = button + " border border-white/15 text-slate-200 hover:bg-white/5";
const danger = button + " text-rose-300 hover:bg-rose-400/10";
const caption = "text-xs leading-5 text-slate-400";
const messages = {
  install: "Installed. Enable this add-on when you're ready.",
  save: "Changes saved. Enable this add-on to use the new settings.",
  enable: "Add-on enabled. New sessions will use these settings.",
  disable: "Add-on disabled. Existing recordings are unchanged.",
  rollback: "Previous settings restored. Enable the add-on to use them.",
  remove: "Add-on removed. Saved tests are unchanged.",
};

type Change = { action: keyof typeof messages; manifest: AddonManifest };

function applyChange({ action, manifest }: Change) {
  const url = api + "/" + encodeURIComponent(manifest.id);
  if (action === "remove") return fetchJson(url, { method: "DELETE" });
  const save = action === "install" || action === "save";
  return fetchJson(save ? api : url, {
    method: save ? "POST" : "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(save ? manifest : action === "rollback" ? { rollback: true } : { enabled: action === "enable" }),
  });
}

function exportManifest(manifest: AddonManifest) {
  const file = new Blob([JSON.stringify(manifest, null, 2) + "\n"], { type: "application/json" });
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = manifest.id + ".json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

function Installed({ item, blockedBy, manage, busy, change }: {
  item: InstalledAddon;
  blockedBy?: string;
  manage: boolean;
  busy: boolean;
  change: (input: Change) => void;
}) {
  const [mode, setMode] = useState<"configure" | "remove" | "rollback" | null>(null);
  const { manifest, enabled, previousVersion, updatedAt } = item;
  const cancel = () => setMode(null);
  return (
    <article className={panel + " flex flex-col gap-4 " + (mode === "configure" ? "col-span-full" : "")}
      aria-label={manifest.name} data-addon-id={manifest.id}>
      <header className="flex flex-wrap items-start justify-between gap-2">
        <AddonTitle manifest={manifest} />
        <span className={"inline-flex items-center gap-1.5 text-xs font-medium " + (enabled ? "text-emerald-300" : "text-slate-400")}>
          <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />{enabled ? "Enabled" : "Disabled"}
        </span>
      </header>
      {manage && mode === "configure" ? (
        <Configure manifest={manifest} busy={busy} cancel={cancel} save={updated => change({ action: "save", manifest: updated })} />
      ) : manage && (mode === "remove" || mode === "rollback") ? (
        <div className="grid gap-3">
          <p className="text-sm leading-6 text-slate-200">{mode === "remove"
            ? "Remove this add-on and its settings from this workspace? Saved tests will stay intact."
            : "Restore the previous configuration (v" + previousVersion + ")? This replaces the current settings and disables this add-on."}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={mode === "remove" ? danger : primary} disabled={busy}
              onClick={() => change({ action: mode, manifest })}>{mode === "remove" ? "Confirm removal" : "Confirm rollback"}</button>
            <button type="button" className={secondary} disabled={busy} onClick={cancel}>Cancel</button>
          </div>
        </div>
      ) : (
        <>
          <div className="grid gap-1 text-sm leading-5 text-slate-300"><RuleSummary manifest={manifest} /></div>
          <div className="mt-auto">
            <p className={caption + " break-all"}>{manifest.id} · v{manifest.version}</p>
            <p className={caption}>Updated <time dateTime={updatedAt}>{new Date(updatedAt).toLocaleString()}</time></p>
            {manage && blockedBy && <p className="mt-2 text-sm text-amber-200">Disable {blockedBy} first. Both add-ons use the same capability.</p>}
            <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-white/10 pt-3">
              {manage && <>
                <button type="button" disabled={busy || !!blockedBy} className={enabled ? secondary : primary}
                  onClick={() => change({ action: enabled ? "disable" : "enable", manifest })}>{enabled ? "Disable" : "Enable"}</button>
                <button type="button" disabled={busy} className={secondary} onClick={() => setMode("configure")}>Configure</button>
                {previousVersion && <button type="button" disabled={busy} className="min-h-10 text-xs! text-amber-200 hover:underline" onClick={() => setMode("rollback")}>Roll back</button>}
              </>}
              <button type="button" className="min-h-10 text-xs! text-cyan-200 hover:underline" onClick={() => exportManifest(manifest)}>Export JSON</button>
              {manage && <button type="button" disabled={busy} className="min-h-10 text-xs! text-rose-300 hover:underline" onClick={() => setMode("remove")}>Remove</button>}
            </div>
          </div>
        </>
      )}
    </article>
  );
}

export default function AddonsSection({ workspace }: { workspace: ActiveWorkspace }) {
  const client = useQueryClient();
  const queryKey = ["addons", workspace.id];
  const manage = can(workspace, "addons:manage");
  const input = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
  const [review, setReview] = useState<AddonManifest | null>(null);
  const [fileError, setFileError] = useState("");
  const list = useQuery({
    queryKey,
    queryFn: ({ signal }) => fetchJson<{ addons: InstalledAddon[] }>(api, { signal }),
  });
  const addons = list.data?.addons ?? [];
  const active = addons.filter(item => item.enabled);
  // Keep a built-in in the same position as it moves from review to active use.
  const catalog = [...builtInAddons, ...addons.map(item => item.manifest).filter(
    manifest => !builtInAddons.some(builtin => builtin.id === manifest.id),
  )];
  const replaces = addons.find((item) => item.manifest.id === review?.id);
  const mutation = useMutation({
    mutationFn: applyChange,
    onSuccess: () => setReview(null),
    onSettled: () => client.invalidateQueries({ queryKey }),
  });
  const busy = reading || mutation.isPending;
  function startReview(manifest: AddonManifest | null) {
    mutation.reset();
    setFileError("");
    setReview(manifest);
  }
  async function importFile(file: File) {
    startReview(null);
    if (file.size > MAX_ADDON_BYTES) {
      setFileError("Choose a JSON file up to " + MAX_ADDON_BYTES / 1024 + " KiB.");
      return;
    }
    setReading(true);
    try {
      const parsed = addonManifestSchema.safeParse(JSON.parse(await file.text()));
      if (!parsed.success) {
        setFileError("Invalid add-on. " + parsed.error.issues[0].message.slice(0, 200));
      } else if (addons.some((item) => JSON.stringify(item.manifest) === JSON.stringify(parsed.data))) {
        setFileError("This exact add-on is already installed.");
      } else {
        setReview(parsed.data);
      }
    } catch {
      setFileError("Could not read this file. Choose a valid JSON add-on.");
    } finally {
      setReading(false);
    }
  }

  return (
    <section className="@container grid min-w-0 gap-4 [overflow-wrap:anywhere]">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1 basis-80">
          <div className="flex flex-wrap items-baseline gap-x-3">
            <h2 className="font-display text-xl font-semibold text-white">Recorder add-ons</h2>
            {list.data && <span className={caption}>{active.length} enabled in {workspace.name}</span>}
          </div>
          <p className="mt-1 text-sm leading-6 text-slate-400">Enable one add-on per capability. Advice never changes your steps or test results.</p>
        </div>
        {manage && !review && list.data && <>
          <input hidden ref={input} type="file" accept=".json,application/json" aria-label="Import JSON"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void importFile(file);
            }} />
          <button className={secondary} type="button" onClick={() => input.current?.click()} disabled={busy}>
            <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" className="size-4">
              <path d="M10 13V2m-5 5 5-5 5 5M3 12v5h14v-5" />
            </svg>
            {reading ? "Reading…" : "Import JSON"}
          </button>
        </>}
      </header>
      {!manage && <p className="text-sm text-slate-300">Ask your workspace owner for permission to manage add-ons.</p>}
      {list.isPending && <p role="status" className={caption}>Loading add-ons…</p>}
      {list.error && <div role="alert" className="text-sm text-rose-300">{list.error.message}
        <button type="button" className={secondary + " ml-3"} onClick={() => void list.refetch()}>Retry</button>
      </div>}
      {(fileError || mutation.error) && <p role="alert" className="text-sm text-rose-300">{fileError || mutation.error?.message}</p>}
      {mutation.isSuccess && <p role="status" className="text-sm text-emerald-300">{messages[mutation.variables.action]}</p>}
      {manage && review ? (
        <section className={panel + " grid gap-4"}>
          <header className="grid gap-3">
            <h3 className="font-display text-lg font-semibold text-white">Review add-on</h3>
            <AddonTitle manifest={review} />
            <p className={caption + " break-all"}>{review.id} · v{review.version}</p>
          </header>
          <div className="grid min-w-0 gap-4 @2xl:grid-cols-2">
            <div className="grid content-start gap-2 text-sm leading-6 text-slate-200">
              <h4 className="font-medium text-white">Settings</h4>
              <RuleSummary manifest={review} />
            </div>
            <Sample manifest={review} />
          </div>
          <div className="border-t border-white/10 pt-4 text-sm leading-6 text-slate-300">
            <p>Requested permission <code className="break-all text-xs text-cyan-200">{review.capabilities[0]}</code></p>
            <p>{addonDetails(review).permission}</p>
            <p className={caption}>TestImprint runs these checks without custom scripts or external services.</p>
          </div>
          <p className="text-sm text-amber-200">{replaces
            ? "This replaces " + replaces.manifest.name + " v" + replaces.manifest.version + " and disables it until you enable it again."
            : "The add-on starts disabled. Enable it after installation."}</p>
          <div className="flex flex-wrap gap-2">
            <button className={primary} type="button" disabled={busy} onClick={() => mutation.mutate({ action: "install", manifest: review })}>{replaces ? "Replace add-on" : "Install add-on"}</button>
            <button className={secondary} type="button" disabled={busy} onClick={() => startReview(null)}>Cancel</button>
          </div>
        </section>
      ) : list.data && (
        <>
          <div className="grid min-w-0 gap-3 @2xl:grid-cols-2">
            {catalog.map(manifest => {
              const item = addons.find(addon => addon.manifest.id === manifest.id);
              if (item) {
                const conflict = active.find(other => other.manifest.id !== item.manifest.id &&
                  other.manifest.capabilities[0] === item.manifest.capabilities[0]);
                return <Installed key={item.manifest.id + item.updatedAt} item={item} blockedBy={conflict?.manifest.name}
                  manage={manage} busy={busy} change={data => { setFileError(""); mutation.mutate(data); }} />;
              }
              return <section key={manifest.id} className={panel + " flex flex-col gap-3"}>
                <AddonTitle manifest={manifest} />
                <p className="text-sm leading-6 text-slate-300">{addonDetails(manifest).description}</p>
                <div className="mt-auto flex flex-wrap items-center justify-between gap-x-3 border-t border-white/10 pt-2">
                  <span className={caption}>Included · v{manifest.version}</span>
                  {manage && <button type="button" className="group inline-flex min-h-10 items-center gap-2 text-sm! font-medium! text-cyan-300 hover:text-cyan-100 disabled:opacity-45"
                    aria-label={"Review " + manifest.name} disabled={busy} onClick={() => startReview(manifest)}>
                    Review
                    <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4 motion-safe:transition-transform motion-safe:group-hover:translate-x-0.5" fill="none" stroke="currentColor" strokeWidth="1.5">
                      <path d="M2 8h12m-5-5 5 5-5 5" />
                    </svg>
                  </button>}
                </div>
              </section>;
            })}
          </div>
          <p className={caption}>Changes apply to new Cloud Recorder sessions and to saved browser flows when you open them. Selector Advisor runs only in the live inspector.</p>
        </>
      )}
    </section>
  );
}
