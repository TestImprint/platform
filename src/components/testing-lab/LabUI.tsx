import { cloneElement, isValidElement, useId, type ReactNode } from "react";
export const labInput =
  "work-field w-full min-w-0 rounded-lg border border-white/10 bg-[#0b121b] px-3 py-2.5 text-sm text-slate-200 outline-none focus:border-cyan-400/60";
export const labButton =
  "work-control inline-flex items-center justify-center rounded-lg border border-cyan-400/30 bg-cyan-400/10 px-4 py-2.5 text-sm font-medium text-cyan-200 transition hover:bg-cyan-400/20 disabled:cursor-not-allowed disabled:opacity-40";
export function LabPanel({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section className="work-panel min-w-0 rounded-2xl border border-white/10 bg-[#0b111a] p-4 sm:p-6">
      <h2 className="work-heading font-display text-xl font-semibold text-white">{title}</h2>
      {description && <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-400">{description}</p>}
      <div className="mt-5 space-y-4">{children}</div>
    </section>
  );
}
export function LabField({ label, children }: { label: string; children: ReactNode }) {
  const generatedId = useId();
  const element = isValidElement<{ id?: string; "aria-label"?: string }>(children) ? children : null;
  const id = element?.props.id || generatedId;
  return (
    <label htmlFor={id} className="block min-w-0 space-y-2">
      <span className="text-xs font-medium text-slate-400">{label}</span>
      {element ? cloneElement(element, { id, "aria-label": element.props["aria-label"] || label }) : children}
    </label>
  );
}
export function LabTabs<T extends string>({
  value,
  onChange,
  items,
  label,
  primary = false,
}: {
  value: T;
  onChange: (value: T) => void;
  items: ReadonlyArray<{ value: T; label: string }>;
  label: string;
  primary?: boolean;
}) {
  return (
    <div
      role="tablist"
      aria-label={label}
      className={primary ? "work-tabs" : "lab-options"}
      onKeyDown={(event) => {
        const keys = ["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp", "Home", "End"];
        if (!keys.includes(event.key)) return;
        event.preventDefault();
        const index = items.findIndex((item) => item.value === value);
        const next =
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? items.length - 1
              : (index + (keys.indexOf(event.key) < 2 ? 1 : -1) + items.length) % items.length;
        event.currentTarget.querySelectorAll("button")[next]?.focus();
        onChange(items[next].value);
      }}
    >
      {items.map((item) => (
        <button
          key={item.value}
          type="button"
          role="tab"
          aria-selected={value === item.value}
          tabIndex={value === item.value ? 0 : -1}
          onClick={() => onChange(item.value)}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}
export function LabNotice({ children, error = false }: { children: ReactNode; error?: boolean }) {
  return (
    <p
      role={error ? "alert" : "status"}
      className={`break-words rounded-lg border px-4 py-3 text-sm leading-6 ${error ? "border-rose-400/20 bg-rose-400/5 text-rose-200" : "border-cyan-400/20 bg-cyan-400/5 text-slate-300"}`}
    >
      {children}
    </p>
  );
}
export function LabJson({ value }: { value: unknown }) {
  return (
    <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-all rounded-xl border border-white/10 bg-black/20 p-4 font-mono text-xs leading-6 text-slate-400">
      {JSON.stringify(value, null, 2)}
    </pre>
  );
}
