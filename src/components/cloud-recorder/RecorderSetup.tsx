import { useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { environmentsQueryOptions } from "@/lib/api";
import Icon from "../navbar/Icon";
import { ToolIcon, viewport } from "./Inspector";
import { RecordingPreview } from "./RecordingPreview";

function validateTargetUrl(raw: string) {
  const value = raw.trim();
  if (!value) return { error: "Enter a URL to start recording." };
  if (/^https?:\/{0,2}$/i.test(value)) return { error: "Add a domain after the protocol." };
  if (
    /^[a-z][a-z0-9+.-]*:/i.test(value) &&
    !/^[^/:]+:\d+(?:[/?#]|$)/.test(value) &&
    !/^https?:\/\//i.test(value)
  ) {
    return { error: "Use a URL that starts with http:// or https://." };
  }
  try {
    const parsed = new URL(/^https?:\/\//i.test(value) ? value : "https://" + value);
    if (parsed.username || parsed.password) return { error: "Remove the username and password from the URL." };
    const host = parsed.hostname;
    if (
      host === "localhost" ||
      host.startsWith("[") ||
      (host.includes(".") && !host.startsWith(".") && !host.endsWith("."))
    ) {
      return { normalized: parsed.href, host: parsed.host };
    }
  } catch {
    // Report malformed input without echoing any pasted credentials.
  }
  return { error: "Enter a valid domain or IP address, such as example.com." };
}

function QuickStart({
  workspaceId,
  editable,
  manage,
  pick,
}: {
  workspaceId: string;
  editable: boolean;
  manage: boolean;
  pick: (url: string) => void;
}) {
  const options = environmentsQueryOptions();
  const environments = useQuery({
    ...options,
    queryKey: [...options.queryKey, workspaceId],
    enabled: !!workspaceId,
  });
  const [all, setAll] = useState(false);
  const targets =
    environments.data?.flatMap((env) => {
      const { host } = validateTargetUrl(env.baseUrl);
      return host ? [{ ...env, host }] : [];
    }) ?? [];
  return (
    <section className="cr-quick" aria-labelledby="cr-quick-title">
      <header className="cr-heading">
        <h2 id="cr-quick-title">Quick start</h2>
        {manage && (
          <Link className="cr-link" to="/dashboard/settings" search={{ tab: "environments" }}>
            Manage environments <Icon name="next" />
          </Link>
        )}
      </header>
      <button
        type="button"
        className="cr-pick"
        disabled={!editable}
        onClick={() => pick(new URL("/recorder-sample.html", window.location.origin).href)}
      >
        <span className="cr-demo">
          <ToolIcon icon="bag" size={18} />
        </span>
        <span>
          <strong>Sample checkout</strong>
          <small>Practice placing an order without a payment.</small>
        </span>
        <span className="cr-pick-label">
          Use sample <ToolIcon icon="insert" />
        </span>
      </button>
      {environments.isError && (
        <p role="alert" className="cr-note">
          Couldn’t load environments.{" "}
          <button type="button" className="cr-link" onClick={() => environments.refetch()}>
            Retry
          </button>
        </p>
      )}
      {(all ? targets : targets.slice(0, 3)).map((env) => (
        <button
          type="button"
          className="cr-pick"
          key={env.id}
          disabled={!editable}
          onClick={() => pick(env.baseUrl)}
        >
          <span>
            <ToolIcon icon="server" size={18} />
          </span>
          <span>
            <strong>{env.label || env.name}</strong>
            <small>{env.host}</small>
          </span>
          <span className="cr-pick-label">
            Use URL <ToolIcon icon="insert" />
          </span>
        </button>
      ))}
      {targets.length > 3 && (
        <button type="button" className="cr-link cr-all" onClick={() => setAll(!all)}>
          {all ? "Show fewer" : "Show all " + targets.length + " environments"}
        </button>
      )}
    </section>
  );
}

function RecordingTips() {
  return (
    <section className="cr-tips" aria-labelledby="cr-tips-title">
      <header className="cr-heading">
        <h2 id="cr-tips-title">How to record</h2>
      </header>
      <ol>
        <li>
          <ToolIcon icon="cursor" size={19} />
          <div>
            <strong>Interact with the page</strong>
            <p>
              Click and type in the remote browser. After typing, press <kbd>Tab</kbd> to capture the field.
            </p>
          </div>
        </li>
        <li>
          <ToolIcon icon="inspect" size={19} />
          <div>
            <strong>Inspect without recording</strong>
            <p>
              Choose Inspect to check a selector or select text. Press <kbd>Esc</kbd> to resume.
            </p>
          </div>
        </li>
        <li>
          <ToolIcon icon="checklist" size={19} />
          <div>
            <strong>Review and save</strong>
            <p>Stop recording, edit the captured steps, then name and save your flow.</p>
          </div>
        </li>
      </ol>
    </section>
  );
}

type SetupProps = {
  url: string;
  onChange: (url: string) => void;
  onStart: (normalized: string) => void;
  editable: boolean;
  manage: boolean;
  workspaceId: string;
  errorMessage: string;
};

export default function RecorderSetup({
  url,
  onChange,
  onStart,
  editable,
  manage,
  workspaceId,
  errorMessage,
}: SetupProps) {
  const input = useRef<HTMLInputElement>(null);
  const [touched, setTouched] = useState(false);
  const validation = validateTargetUrl(url);
  const error = errorMessage || ((touched || url.trim()) && validation.error);
  function pick(value: string) {
    onChange(value);
    input.current?.focus();
  }
  return (
    <>
      <section className="cr-setup" aria-labelledby="cr-new-title">
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            setTouched(true);
            if (editable && validation.normalized) onStart(validation.normalized);
          }}
        >
          <h2 id="cr-new-title" className="font-display">
            New recording
          </h2>
          <p>Capture clicks, typing, and navigation as editable test steps.</p>
          <label htmlFor="cr-url">Starting URL</label>
          <div className="cr-start">
            <div className="cr-address">
              <ToolIcon icon="globe" size={18} />
              <input
                id="cr-url"
                ref={input}
                type="url"
                aria-label="Recording URL"
                placeholder="https://example.com"
                value={url}
                onChange={(e) => onChange(e.target.value)}
                disabled={!editable}
                autoCapitalize="off"
                spellCheck={false}
                autoComplete="off"
                aria-invalid={!!validation.error && !!error}
                aria-describedby="cr-url-hint"
              />
              {url && editable && (
                <button
                  type="button"
                  aria-label="Clear URL"
                  onClick={() => {
                    setTouched(false);
                    pick("");
                  }}
                >
                  <ToolIcon icon="close" />
                </button>
              )}
            </div>
            <button
              type="submit"
              className="cr-button cr-primary"
              disabled={!editable || !validation.normalized}
            >
              <Icon name="record" />
              Start recording
            </button>
          </div>
          <div id="cr-url-hint">
            {!editable ? (
              <p className="cr-note">Recording requires permission to edit flows.</p>
            ) : error ? (
              <p className="cr-error" role="alert">
                {error}
              </p>
            ) : (
              <p className="cr-note">Use a URL the cloud browser can reach. Sign in with a test account.</p>
            )}
          </div>
          <div className="cr-specs">
            <span>
              <Icon name="browser" />
              Chromium
            </span>
            <span>
              <ToolIcon icon="screen" />
              {viewport.width} × {viewport.height}
            </span>
            <span>
              <ToolIcon icon="shield" />
              Fresh session
            </span>
          </div>
        </form>
        <RecordingPreview />
      </section>
      <div className="cr-resources">
        <QuickStart editable={editable} manage={manage} workspaceId={workspaceId} pick={pick} />
        <RecordingTips />
      </div>
    </>
  );
}
