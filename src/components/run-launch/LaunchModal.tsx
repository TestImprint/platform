import { useEffect, useRef, type ReactNode } from "react";

export function LaunchModal({ labelledBy, onClose, children }: { labelledBy: string; onClose: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const backdropPress = useRef(false);

  useEffect(() => {
    const element = dialog.current;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (element && !element.open) element.showModal();
    return () => {
      element?.close();
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  function outsideDialog(element: HTMLDialogElement, x: number, y: number) {
    const bounds = element.getBoundingClientRect();
    return x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom;
  }

  return (
    <dialog
      ref={dialog}
      aria-modal="true"
      aria-labelledby={labelledBy}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onPointerDown={(event) => { backdropPress.current = event.target === event.currentTarget && outsideDialog(event.currentTarget, event.clientX, event.clientY); }}
      onClick={(event) => { if (backdropPress.current && event.target === event.currentTarget && outsideDialog(event.currentTarget, event.clientX, event.clientY)) onClose(); backdropPress.current = false; }}
      className="m-auto max-h-[92dvh] w-[calc(100%_-_24px)] max-w-2xl overflow-y-auto rounded-2xl border border-white/15 bg-[var(--workspace-panel,#171c24)] p-4 text-slate-100 shadow-[0_24px_80px_rgba(0,0,0,0.6)] backdrop:bg-black/75 sm:p-6"
    >
      {children}
    </dialog>
  );
}
