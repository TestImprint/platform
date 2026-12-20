import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { fetchJson } from "@/lib/fetch-json";
import type { SystemUpdateCommand, SystemUpdateRequest, SystemUpdateState } from "@/lib/system-updates";

const endpoint = "/api/update-center/system";
type Receipt = { id: string };

function uploadPackage(request: XMLHttpRequest, file: File, params: URLSearchParams, progress: (n: number) => void) {
  return new Promise<Receipt>((resolve, reject) => {
    request.open("POST", endpoint + "/upload?" + params);
    request.setRequestHeader("Content-Type", "application/octet-stream");
    request.responseType = "json";
    request.upload.onprogress = event => {
      if (event.lengthComputable) progress(Math.floor(event.loaded / event.total * 100));
    };
    request.onload = () => {
      if (request.status === 202 && request.response?.id) resolve(request.response);
      else reject(new Error(request.response?.error || "The appliance did not accept this package."));
    };
    request.onabort = () => reject(new Error("Upload stopped. Check update history before uploading again."));
    request.onerror = () => reject(new Error("Upload interrupted. Check update history before uploading again."));
    request.send(file);
  });
}

function acknowledged(state: SystemUpdateState | undefined, id: string) {
  return state?.host?.active?.id === id || state?.host?.history.some(job => job.id === id);
}

export function useSystemUpdates(workspaceId: string, userId: string) {
  const [receipt, setReceipt] = useState<Receipt>();
  const [sending, setSending] = useState(false);
  const [progress, setProgress] = useState<number>();
  const [error, setError] = useState("");
  const upload = useRef<XMLHttpRequest | null>(null);
  useEffect(() => () => upload.current?.abort(), []);

  const query = useQuery({
    queryKey: ["system-updates", workspaceId, userId],
    queryFn: async ({ signal }) => {
      const state = await fetchJson<SystemUpdateState>(endpoint, { signal, cache: "no-store" });
      if (state.workspaceId !== workspaceId) throw new Error("Your active workspace changed. Reload this page.");
      return state;
    },
    gcTime: 0,
    retry: false,
    refetchInterval: ({ state: { data, error } }) => {
      if (receipt && !acknowledged(data, receipt.id)) return 2_000;
      const active = data?.host?.active;
      if (active && active.phase !== "scheduled") return 2_000;
      if (error || data?.service === "stale" || data?.service === "unavailable") return 5_000;
      return data?.service === "ready" ? 30_000 : false;
    },
  });
  const state = query.data;
  const host = state?.host;
  const ready = !!state?.operator && state.service === "ready" && !!state.current && state.current === host?.current;
  const waiting = receipt && !acknowledged(state, receipt.id);
  const busy = !ready || query.isError || !!host?.recoveryRequired || sending || !!waiting;
  // Once the service has seen this ID, it may safely age out of the 30-job history.
  useEffect(() => {
    if (receipt && !waiting) setReceipt(undefined);
  }, [receipt, waiting]);

  async function submit(command: SystemUpdateCommand | File) {
    if (busy || !state?.current || !host) return;
    const cancel = !(command instanceof File) && command.action === "cancel";
    if (cancel ? host.active?.phase !== "scheduled" : !!host.active) return;
    setError("");
    setSending(true);
    const current = state.current;
    try {
      let accepted: Receipt;
      if (command instanceof File) {
        upload.current = new XMLHttpRequest();
        setProgress(0);
        accepted = await uploadPackage(upload.current, command, new URLSearchParams({ workspaceId, current }), setProgress);
      } else {
        const payload: SystemUpdateRequest = { workspaceId, current, ...command };
        accepted = await fetchJson<Receipt>(endpoint + "/jobs", {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
        });
      }
      // A receipt only confirms transport. The service reports the outcome separately.
      if (!accepted?.id) throw new Error("Missing job ID. Check the history before trying again.");
      setReceipt(accepted);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not submit this request.");
    } finally {
      upload.current = null;
      setProgress(undefined);
      setSending(false);
      void query.refetch();
    }
  }

  return {
    query, submit, error, progress, abort: () => upload.current?.abort(),
    busy, locked: busy || !!host?.active, ready, waiting: waiting ? receipt.id : null,
  };
}
