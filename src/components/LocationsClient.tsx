import { can } from "@/lib/permissions";
import { useAuth } from "@/lib/auth";
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { PrivateLocationSummary } from "@/lib/types";
import { fetchJson } from "@/lib/fetch-json";
import { relativeTime } from "./dashboard-home";
import Icon from "./navbar/Icon";
import "./execution.css";

type Enrollment = { locationId: string; locationName: string; token: string };
type Change =
  | { kind: "create"; name: string }
  | { kind: "rename"; location: PrivateLocationSummary; name: string }
  | { kind: "rotate" | "toggle"; location: PrivateLocationSummary };

function inferApiBaseUrl(): string {
  if (typeof window === "undefined") return "http://localhost:3001";
  if (window.location.port === "5173") return `${window.location.protocol}//${window.location.hostname}:3001`;
  return window.location.origin;
}

async function updateLocation(action: Change): Promise<Enrollment | null> {
  if (action.kind === "create") {
    const { location, enrollmentToken } = await fetchJson<{
      location: PrivateLocationSummary;
      enrollmentToken: string;
    }>("/api/locations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: action.name.trim() }),
    });
    return { locationId: location.id, locationName: location.name, token: enrollmentToken };
  }
  const { location } = action;
  const path = "/api/locations/" + encodeURIComponent(location.id);
  if (action.kind === "rotate") {
    const { enrollmentToken } = await fetchJson<{ enrollmentToken: string }>(
      path + "/rotate-enrollment-token",
      { method: "POST" },
    );
    return { locationId: location.id, locationName: location.name, token: enrollmentToken };
  }
  await fetchJson(path, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(
      action.kind === "rename" ? { name: action.name.trim() } : { active: !location.active },
    ),
  });
  return null;
}

export default function LocationsClient({ locations }: { locations: PrivateLocationSummary[] }) {
  const { user } = useAuth();
  const canManage = can(user?.activeWorkspace, "locations:manage");
  const client = useQueryClient();
  const [editing, setEditing] = useState("");
  const [draft, setDraft] = useState("");
  const [newName, setNewName] = useState("");
  const [filter, setFilter] = useState("All");
  const [issuedToken, setIssuedToken] = useState<Enrollment | null>(null);
  const [copied, setCopied] = useState("");
  const refresh = () => client.invalidateQueries({ queryKey: ["locations"] });
  const change = useMutation({
    mutationFn: updateLocation,
    onSuccess: async (result, action) => {
      if (action.kind === "create") {
        setNewName("");
        setFilter("All");
      }
      if (action.kind === "rename") setEditing("");
      if (result) {
        setIssuedToken(result);
        setCopied("");
      }
      await refresh();
    },
  });
  async function copyToken() {
    if (!issuedToken) return;
    try {
      await navigator.clipboard.writeText(issuedToken.token);
      setCopied("Copied");
    } catch {
      setCopied("Select and copy the token manually.");
    }
  }
  const statusOf = (l: PrivateLocationSummary) =>
    !l.active ? "Disabled" : l.status === "online" ? "Online" : "Offline";
  const visible = locations.filter((l) => filter === "All" || filter === statusOf(l));
  const canCreate = canManage && !change.isPending && !!newName.trim();

  return (
    <div className="ex-workspace">
      <header className="ex-head">
        <h1 className="font-display">Private locations</h1>
        <a className="ex-link" href="/docs/private-locations">
          <Icon name="doc" /> Connector guide
        </a>
        <button
          type="button"
          className="ex-button ex-square"
          title="Refresh locations"
          aria-label="Refresh locations"
          onClick={() => void refresh()}
        >
          <Icon name="refresh" />
        </button>
      </header>
      <div className="ex-pills" role="group" aria-label="Location status">
        {["All", "Online", "Offline", "Disabled"].map((status) => (
          <button
            key={status}
            type="button"
            onClick={() => setFilter(status)}
            aria-pressed={filter === status}
            data-tone={status === "Online" ? "green" : status === "Offline" ? "amber" : undefined}
          >
            {status}
            <strong>
              {status === "All" ? locations.length : locations.filter((l) => statusOf(l) === status).length}
            </strong>
          </button>
        ))}
      </div>
      {change.error && (
        <p role="alert" className="ex-error">
          {change.error.message}
        </p>
      )}
      <div className="ex-grid ex-locations">
        <section className="ex-box ex-catalog">
          <div className="ex-tools">
            <h2>Network agents</h2>
            <span className="ex-count">{visible.length}</span>
          </div>
          {!visible.length && (
            <div className="ex-empty">
              <span className="ex-icon">
                <Icon name="hybrid" />
              </span>
              <strong>{locations.length ? "No matching locations" : "No private locations yet"}</strong>
              {locations.length ? (
                <button type="button" className="ex-button" onClick={() => setFilter("All")}>
                  Show all locations
                </button>
              ) : (
                <p>Create a location to enroll an agent on your private network.</p>
              )}
            </div>
          )}
          {visible.map((location) => (
            <article key={location.id}>
              <div className="ex-row">
                <span className="ex-icon">
                  <Icon name="hybrid" />
                </span>
                <div>
                  <h3>{location.name}</h3>
                  <p>{location.connectorName || "No agent assigned"}</p>
                </div>
                <span
                  className="ex-status"
                  data-tone={statusOf(location) === "Online" ? "green" : location.active ? "amber" : "muted"}
                >
                  {statusOf(location)}
                </span>
              </div>
              <dl className="ex-location-stats">
                <div>
                  <dt>Last seen</dt>
                  <dd>
                    {location.lastSeenAt ? (
                      <time
                        dateTime={location.lastSeenAt}
                        title={new Date(location.lastSeenAt).toLocaleString()}
                      >
                        {relativeTime(location.lastSeenAt)}
                      </time>
                    ) : (
                      "Never"
                    )}
                  </dd>
                </div>
                <div>
                  <dt>Runs</dt>
                  <dd>{location._count?.runs ?? 0}</dd>
                </div>
                <div>
                  <dt>Schedules</dt>
                  <dd>{location._count?.suiteSchedules ?? 0}</dd>
                </div>
              </dl>
              {canManage &&
                (editing === location.id ? (
                  <form
                    className="ex-actions"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (draft.trim()) change.mutate({ kind: "rename", location, name: draft });
                    }}
                  >
                    <input
                      className="flex-1"
                      aria-label="Location name"
                      required
                      maxLength={120}
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                    />
                    <button className="ex-button ex-primary" disabled={!draft.trim() || change.isPending}>
                      Save Name
                    </button>
                    <button className="ex-button" type="button" onClick={() => setEditing("")}>
                      Cancel
                    </button>
                  </form>
                ) : (
                  <div className="ex-actions">
                    <button
                      className="ex-button ex-small"
                      type="button"
                      disabled={change.isPending}
                      onClick={() => {
                        setDraft(location.name);
                        setEditing(location.id);
                      }}
                    >
                      Rename
                    </button>
                    <button
                      className="ex-button ex-small"
                      type="button"
                      disabled={change.isPending}
                      onClick={() => {
                        if (window.confirm("Replace the current enrollment token for " + location.name + "?"))
                          change.mutate({ kind: "rotate", location });
                      }}
                    >
                      Rotate Token
                    </button>
                    <button
                      className="ex-button ex-small ml-auto"
                      type="button"
                      disabled={change.isPending}
                      onClick={() => change.mutate({ kind: "toggle", location })}
                    >
                      {location.active ? "Disable" : "Enable"}
                    </button>
                  </div>
                ))}
            </article>
          ))}
        </section>
        {canManage && (
          <section className="ex-box">
            {issuedToken ? (
              <>
                <h2>Enrollment token</h2>
                <p className="ex-note">Save this token for {issuedToken.locationName} before closing.</p>
                <pre className="ex-code">{`TESTIMPRINT_CONNECTOR_API_URL=${inferApiBaseUrl()}
TESTIMPRINT_CONNECTOR_LOCATION_ID=${issuedToken.locationId}
TESTIMPRINT_CONNECTOR_ENROLLMENT_TOKEN=${issuedToken.token}
npm run connector:agent`}</pre>
                <div className="ex-actions">
                  <button className="ex-button ex-primary" type="button" onClick={copyToken}>
                    Copy Token
                  </button>
                  <button className="ex-button" type="button" onClick={() => setIssuedToken(null)}>
                    Done
                  </button>
                </div>
                <p className="ex-note" role="status">
                  {copied}
                </p>
              </>
            ) : (
              <>
                <h2>Connect an agent</h2>
                <p className="ex-note">
                  Name the network where your tests will run. Creating a location generates an enrollment token.
                </p>
                <form
                  className="mt-4 space-y-4"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (canCreate) change.mutate({ kind: "create", name: newName });
                  }}
                >
                  <label className="block">
                    Location name
                    <input
                      className="mt-2 block w-full"
                      name="location"
                      value={newName}
                      onChange={(e) => setNewName(e.target.value)}
                      maxLength={120}
                      placeholder="Location name (e.g. US-East VPC)"
                    />
                  </label>
                  <button type="submit" className="ex-button ex-primary" disabled={!canCreate}>
                    <Icon name="plus" />
                    Create Location
                  </button>
                </form>
              </>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
