import { useId, useState, type ComponentProps, type ReactNode } from "react";

const paths = {
  email: "M4.5 4.5h15a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2v-11a2 2 0 0 1 2-2ZM3 6l7.8 6a2 2 0 0 0 2.4 0L21 6",
  lock: "M7 10V7a5 5 0 0 1 10 0v3M6 10h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2Zm6 4v3",
  eye: "M2 12s3.4-7 10-7 10 7 10 7-3.4 7-10 7S2 12 2 12Zm13 0a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z",
  hidden: "m3 3 18 18M10 5.2A10 10 0 0 1 12 5c6.6 0 10 7 10 7a19 19 0 0 1-3 4M6 7a18 18 0 0 0-4 5s3.4 7 10 7q2.7 0 5-1.4M10 10a3 3 0 0 0 4 4",
  workspace: "m12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5",
  code: "M5 9h15M4 15h15M10 3 7 21M17 3l-3 18",
  arrow: "M4 12h16m-7-7 7 7-7 7",
  outward: "M5 19 19 5M6 5h13v13",
  moon: "M21 13A9 9 0 1 1 11 3a7.3 7.3 0 0 0 10 10Z",
  sun: "M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M19 5l-1.4 1.4M6.4 17.6 5 19",
};

export function AuthIcon({ name }: { name: keyof typeof paths }) {
  return (
    <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
      <path d={paths[name]} />
    </svg>
  );
}

type FieldProps = ComponentProps<"input"> & {
  label: ReactNode;
  action?: ReactNode;
  icon: "email" | "lock" | "workspace" | "code";
};

export function AuthField({ label, icon, action, type = "text", ...input }: FieldProps) {
  const id = useId();
  const [visible, setVisible] = useState(false);
  const password = type === "password";
  const toggleLabel = visible ? "Hide password" : "Show password";

  return (
    <div className="auth-field">
      <div className="auth-label">
        <label htmlFor={id}>{label}</label>
        {action}
      </div>
      <div className="auth-input">
        <AuthIcon name={icon} />
        <input id={id} type={password && visible ? "text" : type}
          autoCapitalize="none" spellCheck={false} {...input} />
        {password && (
          <button type="button" aria-label={toggleLabel} title={toggleLabel} aria-controls={id}
            onClick={() => setVisible(!visible)}>
            <AuthIcon name={visible ? "hidden" : "eye"} />
          </button>
        )}
      </div>
    </div>
  );
}

export function AuthSubmit({ pending, children }: { pending: boolean; children: ReactNode }) {
  return (
    <button className="auth-primary" type="submit" disabled={pending} aria-busy={pending}>
      {children}
      {pending ? <span className="auth-spinner" aria-hidden="true" /> : <AuthIcon name="arrow" />}
    </button>
  );
}
