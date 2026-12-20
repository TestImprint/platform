import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { button, Modal, primary } from "@/components/case-library/ui";
import { aiProviders } from "@/lib/ai-settings";
import { fetchJson } from "@/lib/fetch-json";
import { reportFormatNames } from "@/lib/security-formats";
import type { Guidance, GuidancePreview } from "@/lib/security-guidance";

type Props = { reportId: string; index: number; workspaceId: string };
const endpoint = "/api/security-guidance";

function Review({ workspaceId, reportId, index, close }: Props & { close: () => void }) {
  const path = endpoint + "/" + encodeURIComponent(reportId) + "/" + index;
  const headers = { "X-Workspace": workspaceId, "Content-Type": "application/json" };
  const preview = useQuery({
    queryKey: ["security-guidance", workspaceId, reportId, index], gcTime: 0, retry: false, refetchOnWindowFocus: false,
    queryFn: ({ signal }) => fetchJson<GuidancePreview>(path, { headers, signal, cache: "no-store" }),
  });
  const explain = useMutation({
    gcTime: 0, retry: false,
    mutationFn: ({ version, destination }: GuidancePreview) => fetchJson<Guidance>(path, {
      method: "POST", headers, body: JSON.stringify({ workspaceId, version, consent: true, ...destination }),
    }),
  });
  const optIn = useMutation({
    retry: false,
    mutationFn: (enabled: boolean) => fetchJson(endpoint + "/consent", {
      method: "PUT", headers, body: JSON.stringify({ workspaceId, enabled }),
    }),
    onSuccess: async () => {
      explain.reset();
      await preview.refetch();
    },
  });
  const data = preview.data;
  const pilot = data?.pilot;
  const ai = data?.destination;
  const busy = optIn.isPending || explain.isPending;
  return (
    <Modal title="Remediation" close={close} busy={false}
      error={preview.error?.message || optIn.error?.message || explain.error?.message || ""}>
      {preview.isPending && <p role="status">Loading the finding…</p>}
      {data && !preview.isError && <div className="grid min-w-0 gap-4 leading-6">
        <section>
          <h3 className="flex flex-wrap gap-2 text-xs font-semibold text-cyan-200">
            <span>{reportFormatNames[data.evidence.format]}</span>
            <span className="capitalize">{data.evidence.category}</span>
            <span className="capitalize">{data.evidence.severity} severity</span>
          </h3>
          <p className="mt-2">{data.local}</p>
        </section>
        <section className="grid gap-2 border-t border-white/10 pt-4">
          {explain.data ? <div role="status" className="space-y-3">
            <h3 className="font-semibold">AI-assisted review</h3>
            <p>{explain.data.reason}</p>
            <p><strong>Follow-up</strong> · {explain.data.action}</p>
            <p><strong>Verify</strong> · {explain.data.verification}</p>
            <p className="text-xs leading-5 text-slate-400">Review this advice against the original evidence. Your report and release decision are unchanged.</p>
          </div> : ai ? <>
            <p className="break-words text-sm">Send only the format, category and severity shown above to <strong>{aiProviders[ai.provider].name}</strong> ({ai.model}) for a tailored review.</p>
            <p className="text-xs leading-5 text-slate-400">Names, IDs, code and raw reports stay private. This uses your workspace AI allowance.</p>
            <button type="button" className={primary + " work-control work-primary mt-1 justify-self-start"}
              disabled={busy} onClick={() => explain.mutate(data)}>
              {explain.isPending ? "Preparing review…" : "Send to AI for review"}
            </button>
          </> : <p className="text-sm text-slate-400">
            {pilot?.available && !pilot.optedIn ? "The workspace owner can enable AI-assisted reviews with OpenAI for members with Review results permission."
              : pilot?.available && pilot.paused ? "The shared AI allowance has been used for this month."
              : "Local guidance is available. AI review is off or unavailable for this account."}
          </p>}
          {pilot?.owner && (pilot.available || pilot.optedIn) && <div className="mt-1 grid gap-2">
            {!pilot.optedIn && <p className="text-xs leading-5 text-slate-400">Each review sends only format, category and severity after confirmation. Reviews share the monthly allowance with test drafts.</p>}
            <button type="button" className={button + " work-control justify-self-start text-xs"}
              disabled={busy} onClick={() => optIn.mutate(!pilot.optedIn)}>
              {optIn.isPending ? "Saving…" : pilot.optedIn ? "Disable AI remediation for workspace" : "Enable AI remediation for workspace"}
            </button>
          </div>}
        </section>
      </div>}
    </Modal>
  );
}

export default function ExplainFinding(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}
        className="work-control rounded-lg border border-white/15 px-3 py-2 text-xs font-semibold text-cyan-200 hover:border-cyan-300/50">
        Remediation
      </button>
      {open && <Review key={[props.workspaceId, props.reportId, props.index].join("/")} {...props} close={() => setOpen(false)} />}
    </>
  );
}
