import { useEffect, useRef } from "react";
import type { ScheduleSummary } from "@/lib/api";

type Props = {
  schedule: ScheduleSummary;
  deleting: boolean;
  onClose: () => void;
  onConfirm: () => void;
  busy: boolean;
  error?: string;
};

export default function ScheduleConfirmation({ schedule, deleting, onClose, onConfirm, busy, error }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current!;
    const opener = document.activeElement;
    element.showModal();
    return () => {
      element.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  const label = deleting ? "Delete schedule" : "Resume schedule";
  return (
    <dialog
      ref={dialog}
      className="sc-editor sc-confirm"
      aria-labelledby="sc-confirm-title"
      aria-describedby="sc-confirm-description"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <header>
        <h2 className="font-display" id="sc-confirm-title">
          {label}?
        </h2>
      </header>
      <div className="sc-confirm-body">
        <strong>{schedule.name || schedule.suite.name}</strong>
        <p id="sc-confirm-description">
          {deleting
            ? "This permanently removes the schedule. The suite and its run history will be kept."
            : "The scheduled time has passed. Resuming may start a run immediately. To run later, cancel and edit the next run time first."}
        </p>
        {error && <p role="alert">{error}</p>}
      </div>
      <footer>
        <button type="button" className="sc-button" disabled={busy} onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className={deleting ? "sc-button sc-danger" : "sc-button sc-primary"}
          disabled={busy}
          onClick={onConfirm}
        >
          {busy ? "Working…" : label}
        </button>
      </footer>
    </dialog>
  );
}
