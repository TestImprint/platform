import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Modal } from "@/components/case-library/ui";
import { fetchJson } from "@/lib/fetch-json";

type Advisory = {
  id: string;
  status: "found" | "not_found";
  reference: { source: "NVD"; url: string };
  published?: string;
  lastModified?: string;
  vulnStatus?: string;
  cvss?: { version: string; baseScore: number; baseSeverity?: string; source: string };
  kev?: { status: "listed" | "not_listed_in_nvd"; dateAdded?: string; dueDate?: string;
    reference?: { source: "CISA KEV"; url: string } };
};
type AdvisoryResult = {
  status: "available" | "unavailable" | "rate_limited" | "no_cves";
  source: "NVD CVE API 2.0";
  fetchedAt?: string;
  cves: string[];
  cvesTruncated: boolean;
  advisories: Advisory[];
  message?: string;
};
type Props = { workspaceId: string; reportId: string; index: number };
const date = (value: string) => new Date(value).toLocaleDateString();

function Review({ workspaceId, reportId, index, close }: Props & { close: () => void }) {
  const result = useQuery({
    queryKey: ["security-advisories", workspaceId, reportId, index],
    queryFn: ({ signal }) => fetchJson<AdvisoryResult>(
      `/api/security-advisories/${encodeURIComponent(reportId)}/${index}`, {
        signal, cache: "no-store", headers: { "X-Workspace": workspaceId },
      }),
    gcTime: 0, retry: false, refetchOnWindowFocus: false,
  });
  const data = result.data;
  return <Modal title="Advisories" close={close} busy={false} error={result.error?.message ?? ""}>
    {result.isPending && <p role="status">Looking up public advisories…</p>}
    {data && <div className="grid gap-4 leading-5">
      <div className="text-xs text-slate-400">
        <span>Source: {data.source}</span>
        {data.fetchedAt && <span> · Checked {date(data.fetchedAt)}</span>}
        {data.cvesTruncated && <p className="mt-2">Additional CVEs were omitted from this finding summary.</p>}
      </div>
      {data.message && <p role="status" className="text-sm">{data.message}</p>}
      {data.status === "available" && <ul className="grid gap-3">
        {data.advisories.map(advisory => <li key={advisory.id} className="rounded-lg border border-white/10 bg-white/[.03] p-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <strong className="font-mono text-xs text-white">{advisory.id}</strong>
            <a href={advisory.reference.url} target="_blank" rel="noopener noreferrer" className="text-xs font-semibold text-cyan-200 underline-offset-2 hover:underline">
              View on NVD ↗
            </a>
          </div>
          {advisory.status === "not_found" ? <p className="mt-2 text-xs text-slate-400">NVD record not found.</p> : <div className="mt-2 grid gap-2 text-xs">
            {advisory.cvss ? <p><strong>{advisory.cvss.source} score:</strong> {advisory.cvss.baseScore.toFixed(1)}
              {advisory.cvss.baseSeverity && ` ${advisory.cvss.baseSeverity.toLowerCase()}`} · CVSS {advisory.cvss.version}</p>
              : <p className="text-slate-400">NVD score unavailable.</p>}
            {advisory.kev?.status === "listed" ? <p><strong>CISA KEV:</strong> Listed
              {advisory.kev.dateAdded && ` · added ${advisory.kev.dateAdded}`}
              {advisory.kev.dueDate && ` · due ${advisory.kev.dueDate}`}
              {advisory.kev.reference && <> · <a href={advisory.kev.reference.url} target="_blank" rel="noopener noreferrer"
                className="text-cyan-200 underline-offset-2 hover:underline">View KEV source ↗</a></>}
            </p> : <p className="text-slate-400"><strong>CISA KEV:</strong> Not listed in NVD data.</p>}
            {advisory.vulnStatus && <p className="text-slate-400">NVD status: {advisory.vulnStatus}</p>}
          </div>}
        </li>)}
      </ul>}
      {(data.status === "unavailable" || data.status === "rate_limited") && <button type="button" className="justify-self-start text-xs font-semibold text-cyan-200"
        onClick={() => void result.refetch()} disabled={result.isFetching}>{result.isFetching ? "Retrying…" : "Retry lookup"}</button>}
      <p className="border-t border-white/10 pt-3 text-xs text-slate-400">Public advisories do not prove that this finding affects the local system or can be exploited here.</p>
    </div>}
  </Modal>;
}

export default function FindingAdvisories(props: Props) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}
      className="work-control rounded-lg border border-white/15 px-3 py-2 text-xs font-semibold text-cyan-200 hover:border-cyan-300/50">
      Advisories
    </button>
    {open && <Review key={`${props.workspaceId}/${props.reportId}/${props.index}`} {...props} close={() => setOpen(false)} />}
  </>;
}
