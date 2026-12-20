import { can } from "@/lib/permissions";
import { lazy, Suspense, useState } from "react";
import { useAuth } from "@/lib/auth";
import { secondary } from "../qase/shared";

const SyncDialog = lazy(() => import("./SyncDialog"));

export default function SyncButton() {
  const { user } = useAuth();
  const workspace = user?.activeWorkspace;
  const [open, setOpen] = useState(false);
  if (!workspace || !can(workspace, "cases:write") || !can(workspace, "suites:write")) return null;
  return (
    <>
      <button type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}
        title="Sync test cases and suites with Qase or local files" className={secondary + " gap-2"}>
        <svg aria-hidden="true" className="size-4 text-cyan-300" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
          <path d="M3 7h17m-5-5 5 5-5 5M21 17H4m5-5-5 5 5 5" />
        </svg>
        Sync
      </button>
      {open && <Suspense fallback={<span role="status" className="text-sm">Opening sync…</span>}>
        <SyncDialog key={workspace.id} onClose={() => setOpen(false)} />
      </Suspense>}
    </>
  );
}
