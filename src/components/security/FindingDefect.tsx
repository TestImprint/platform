import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Modal, button, field, primary } from "@/components/case-library/ui";
import { useAuth } from "@/lib/auth";
import { fetchJson } from "@/lib/fetch-json";
import { can } from "@/lib/permissions";
import { DEFECT_STATES, type SecurityDefect } from "@/lib/security-defects";

type Props = { reportId: string; index: number; workspaceId: string };
type Member = { id: string; name: string | null; email: string };
type Links = { defects: SecurityDefect[] };
const labels = { open: "Open", in_progress: "In progress", resolved: "Resolved" };
const path = (reportId: string) => "/api/security-defects/" + encodeURIComponent(reportId);
const keys = (workspaceId: string, reportId: string) => ["security-defects", workspaceId, reportId];

function EditDefect({ workspaceId, reportId, index, defect, members, close }: Props & {
  defect?: SecurityDefect;
  members: Member[];
  close: () => void;
}) {
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: async (values: FormData) => {
      const assigneeId = values.get("assigneeId");
      const body = defect
        ? { assigneeId, version: defect.version, status: values.get("status") }
        : { assigneeId, index };
      return fetchJson<SecurityDefect>(path(reportId) + (defect ? "/" + index : ""), {
        method: defect ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json", "X-Workspace": workspaceId },
        body: JSON.stringify(body),
      });
    },
    onSuccess: result => {
      client.setQueryData<Links>(keys(workspaceId, reportId), previous => ({
        defects: [...(previous?.defects ?? []).filter(row => row.index !== index), result],
      }));
      void client.invalidateQueries({ queryKey: ["navbar"] });
      close();
    },
    onSettled: () => client.invalidateQueries({ queryKey: ["security-defects", workspaceId] }),
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!save.isPending) save.mutate(new FormData(event.currentTarget));
  }

  const current = members.find(member => member.id === defect?.assigneeId);
  return (
    <Modal title={defect ? "Edit security defect" : "Create security defect"} close={close}
      busy={save.isPending} error={save.error?.message ?? ""}>
      <form className="grid min-w-0 gap-4" onSubmit={submit}>
        <p className="text-sm leading-5 text-slate-300">
          {defect ? "Changing a defect does not change the original report verdict." :
            "Track this finding inside the workspace. Matching findings in later reports will share this defect when a stable identifier is available."}
        </p>
        <label className="grid min-w-0 gap-1.5 text-xs font-medium text-slate-300">Assignee
          <select className={field + " work-field w-full"} name="assigneeId" required defaultValue={current?.id ?? ""}>
            <option disabled value="">{defect && !current ? "Former member — choose a new assignee" : "Select a workspace member"}</option>
            {members.map(member => <option key={member.id} value={member.id}>
              {member.name ? `${member.name} (${member.email})` : member.email}
            </option>)}
          </select>
        </label>
        {defect && <label className="grid min-w-0 gap-1.5 text-xs font-medium text-slate-300">Defect status
          <select className={field + " work-field w-full"} name="status" defaultValue={defect.status}>
            {DEFECT_STATES.map(status => <option value={status} key={status}>{labels[status]}</option>)}
          </select>
        </label>}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={button + " work-control"} onClick={close}>Cancel</button>
          <button type="submit" className={primary + " work-control work-primary"} disabled={!members.length}>
            {save.isPending ? "Saving…" : defect ? "Save changes" : "Assign defect"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export default function FindingDefect(props: Props) {
  const { reportId, workspaceId, index } = props;
  const { user } = useAuth();
  const manage = user?.activeWorkspace?.id === workspaceId && can(user.activeWorkspace, "defects:manage");
  // Capture the version at open. A background refresh must not authorize a stale edit.
  const [editing, setEditing] = useState<{ defect?: SecurityDefect } | null>(null);
  const links = useQuery({
    queryKey: keys(workspaceId, reportId), staleTime: 30_000,
    queryFn: ({ signal }) => fetchJson<Links>(path(reportId), { signal, headers: { "X-Workspace": workspaceId } }),
  });
  const defect = links.data?.defects.find(row => row.index === index);
  const members = useQuery({
    queryKey: ["quality", "assignees", workspaceId], staleTime: 30_000, enabled: !!defect || !!editing,
    queryFn: ({ signal }) => fetchJson<Member[]>("/api/quality/assignees", { signal, headers: { "X-Workspace": workspaceId } }),
  });

  const control = "work-control max-w-full rounded-lg border border-white/15 px-3 py-2 text-xs font-semibold text-cyan-200 hover:border-cyan-300/50";
  if (links.isError || ((defect || editing) && members.isError)) {
    return <button type="button" className={control} onClick={() => void (links.isError ? links : members).refetch()}>Retry defect details</button>;
  }
  if (!links.data || (!defect && !manage)) return null;
  const assignee = members.data?.find(member => member.id === defect?.assigneeId);
  const text = defect
    ? `${labels[defect.status]} · ${assignee?.name || assignee?.email || (members.data ? "Former member" : "Loading…")}`
    : "Create defect";
  if (!manage) return <span className="break-all text-xs text-slate-300">{text}</span>;
  return (
    <>
      <button type="button" className={control} disabled={!!editing} aria-haspopup="dialog"
        onClick={() => setEditing({ defect })}>
        <span className="truncate">{editing && !members.data ? "Loading members…" : text}</span>
      </button>
      {editing && members.data && <EditDefect {...props} defect={editing.defect}
        members={members.data} close={() => setEditing(null)} />}
    </>
  );
}
