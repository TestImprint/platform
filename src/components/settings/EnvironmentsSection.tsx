import { can } from "@/lib/permissions";
import { useState } from "react";
import { motion } from "framer-motion";
import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import type { AuthUser } from "@/lib/auth";
import {
  environmentsQueryOptions,
  environmentVariablesQueryOptions,
  type EnvironmentSummary,
  type EnvironmentVariable as EnvVar,
} from "@/lib/api";
import { fadeUp } from "@/lib/motion";

/* ── Environments Section ────────────────────────────────────────────────── */

export function EnvironmentsSection({
  user,
  queryClient,
}: {
  user: NonNullable<AuthUser>;
  queryClient: QueryClient;
}) {
  const canManage = can(user.activeWorkspace, "environments:manage");
  const { data: envs = [] } = useQuery(environmentsQueryOptions());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);

  const activeId = selectedId ?? envs[0]?.id ?? null;
  const activeEnv = envs.find((e) => e.id === activeId) ?? null;

  if (!canManage) {
    return (
      <motion.div variants={fadeUp} className="rounded-xl border border-white/10 bg-white/[0.02] p-8 text-center">
        <p className="text-sm text-slate-300">
          Ask your workspace owner for permission to manage environments.
        </p>
      </motion.div>
    );
  }

  return (
    <motion.div variants={fadeUp} className="space-y-6">
      <div className="rounded-xl border border-white/10 bg-white/[0.02] p-6">
        <div className="environment-header flex items-start justify-between gap-4">
          <div>
            <h2 className="text-xl font-bold text-white">Environments</h2>
            <p className="text-xs text-slate-500 mt-1 max-w-2xl">
              Set a base URL and use <code className="text-slate-300">{"{{VAR_NAME}}"}</code> in your tests.
              Runs use the selected environment’s origin.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowCreate((v) => !v)}
            className="rounded-md bg-cyan-500/10 border border-cyan-500/30 px-3 py-1.5 text-xs font-medium text-cyan-300 hover:bg-cyan-500/20"
          >
            {showCreate ? "Cancel" : "+ New environment"}
          </button>
        </div>

        {showCreate && (
          <CreateEnvironmentForm
            onCreated={(id) => {
              setShowCreate(false);
              setSelectedId(id);
              queryClient.invalidateQueries({ queryKey: ["environments"] });
            }}
          />
        )}
      </div>

      {envs.length === 0 ? (
        <div className="rounded-xl border border-white/10 bg-white/[0.02] p-8 text-center">
          <p className="text-sm text-slate-400">
            No environments yet. Create one to start parameterizing your runs.
          </p>
        </div>
      ) : (
        <div className="environment-list">
          {/* Environment list */}
          <div className="rounded-xl border border-white/10 bg-white/[0.02] p-2 self-start">
            {envs.map((e) => (
              <button
                key={e.id}
                type="button"
                aria-pressed={e.id === activeId}
                onClick={() => setSelectedId(e.id)}
                className={`w-full flex items-center gap-2 rounded-md px-3 py-2 text-left transition-colors ${
                  e.id === activeId
                    ? "bg-cyan-500/10 text-cyan-300"
                    : "text-slate-300 hover:bg-white/[0.04]"
                }`}
              >
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium truncate">{e.label}</p>
                  <p className="text-[11px] text-slate-500 truncate">
                    {e.name} · {e.variableCount} {e.variableCount === 1 ? "var" : "vars"}
                  </p>
                </div>
                {e.isDefault && (
                  <span className="text-[9px] uppercase tracking-wider text-cyan-400">Default</span>
                )}
              </button>
            ))}
          </div>

          {/* Active environment detail */}
          {activeEnv && (
            <EnvironmentDetail
              env={activeEnv}
              canReveal={user.activeWorkspace?.role === "owner"}
              onChanged={() => queryClient.invalidateQueries({ queryKey: ["environments"] })}
              onDeleted={() => {
                setSelectedId(null);
                queryClient.invalidateQueries({ queryKey: ["environments"] });
              }}
            />
          )}
        </div>
      )}
    </motion.div>
  );
}

function CreateEnvironmentForm({ onCreated }: { onCreated: (id: string) => void }) {
  const [name, setName] = useState("");
  const [label, setLabel] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [error, setError] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: async () => {
      const res = await fetch("/api/environments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.trim(), label: label.trim(), baseUrl: baseUrl.trim() }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Failed to create environment");
      return json as { id: string };
    },
    onSuccess: (data) => {
      onCreated(data.id);
      setName("");
      setLabel("");
      setBaseUrl("");
      setError(null);
    },
    onError: (err: Error) => setError(err.message),
  });

  return (
    <div className="mt-4 grid grid-cols-1 sm:grid-cols-3 gap-2">
      <input
        type="text"
        placeholder="Label (Staging)"
        value={label}
        onChange={(e) => {
          setLabel(e.target.value);
          if (!name && e.target.value) {
            setName(e.target.value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, ""));
          }
        }}
        className="rounded-md bg-white/5 border border-white/10 px-3 py-2 text-sm text-white"
      />
      <input
        type="text"
        placeholder="name (staging)"
        value={name}
        onChange={(e) => setName(e.target.value.toLowerCase())}
        className="rounded-md bg-white/5 border border-white/10 px-3 py-2 text-sm text-white font-mono"
      />
      <input
        type="url"
        placeholder="https://staging.example.com"
        value={baseUrl}
        onChange={(e) => setBaseUrl(e.target.value)}
        className="rounded-md bg-white/5 border border-white/10 px-3 py-2 text-sm text-white font-mono"
      />
      {error && <p className="sm:col-span-3 text-xs text-rose-400">{error}</p>}
      <div className="sm:col-span-3 flex justify-end">
        <button
          type="button"
          onClick={() => create.mutate()}
          disabled={!name.trim() || !label.trim() || !baseUrl.trim() || create.isPending}
          className="rounded-md bg-cyan-500 px-4 py-1.5 text-xs font-medium text-white disabled:opacity-50"
        >
          {create.isPending ? "Creating…" : "Create environment"}
        </button>
      </div>
    </div>
  );
}

function EnvironmentDetail({
  env,
  canReveal,
  onChanged,
  onDeleted,
}: {
  env: EnvironmentSummary;
  canReveal: boolean;
  onChanged: () => void;
  onDeleted: () => void;
}) {
  const queryClient = useQueryClient();
  const { data: variables = [] } = useQuery(environmentVariablesQueryOptions(env.id));
  const [editingMeta, setEditingMeta] = useState(false);
  const [label, setLabel] = useState(env.label);
  const [baseUrl, setBaseUrl] = useState(env.baseUrl);

  const updateEnv = useMutation({
    mutationFn: async (data: Partial<{ label: string; baseUrl: string; isDefault: boolean }>) => {
      const res = await fetch(`/api/environments/${env.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      if (!res.ok) throw new Error((await res.json()).error ?? "Update failed");
      return res.json();
    },
    onSuccess: () => {
      onChanged();
      setEditingMeta(false);
    },
  });

  const deleteEnv = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/api/environments/${env.id}`, { method: "DELETE" });
      if (!res.ok && res.status !== 204) throw new Error("Delete failed");
    },
    onSuccess: () => onDeleted(),
  });

  return (
    <div className="space-y-4">
      {/* Meta card */}
      <div className="rounded-xl border border-white/10 bg-white/[0.02] p-5">
        <div className="environment-header flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            {editingMeta ? (
              <div className="space-y-2">
                <input
                  type="text"
                  aria-label="Environment label"
                  placeholder="Label"
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  className="w-full rounded-md bg-white/5 border border-white/10 px-3 py-1.5 text-sm text-white"
                />
                <input
                  type="url"
                  aria-label="Base URL"
                  placeholder="https://example.com"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  className="w-full rounded-md bg-white/5 border border-white/10 px-3 py-1.5 text-sm text-white font-mono"
                />
              </div>
            ) : (
              <>
                <h3 className="text-lg font-semibold text-white">{env.label}</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  <span className="font-mono">{env.name}</span> · <span className="font-mono">{env.baseUrl}</span>
                </p>
              </>
            )}
          </div>
          <div className="flex items-center gap-2 flex-wrap shrink-0">
            {!env.isDefault && (
              <button
                type="button"
                onClick={() => updateEnv.mutate({ isDefault: true })}
                className="rounded-md border border-white/10 bg-white/5 px-3 py-1 text-xs text-slate-300 hover:bg-white/10"
              >
                Set default
              </button>
            )}
            {editingMeta ? (
              <>
                <button
                  type="button"
                  onClick={() => updateEnv.mutate({ label, baseUrl })}
                  className="rounded-md bg-cyan-500 px-3 py-1 text-xs font-medium text-white"
                >
                  Save
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditingMeta(false);
                    setLabel(env.label);
                    setBaseUrl(env.baseUrl);
                  }}
                  className="rounded-md border border-white/10 bg-white/5 px-3 py-1 text-xs text-slate-300"
                >
                  Cancel
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => setEditingMeta(true)}
                className="rounded-md border border-white/10 bg-white/5 px-3 py-1 text-xs text-slate-300 hover:bg-white/10"
              >
                Edit
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                if (confirm(`Delete environment "${env.label}"?`)) deleteEnv.mutate();
              }}
              className="rounded-md border border-rose-500/20 bg-rose-500/5 px-3 py-1 text-xs text-rose-300 hover:bg-rose-500/15"
            >
              Delete
            </button>
          </div>
        </div>
      </div>

      {/* Variables */}
      <div className="rounded-xl border border-white/10 bg-white/[0.02]">
        <div className="px-5 py-3 border-b border-white/[0.06] flex items-center justify-between">
          <h4 className="text-sm font-semibold text-white">Variables</h4>
          <span className="text-xs text-slate-500">
            {variables.length} {variables.length === 1 ? "variable" : "variables"}
          </span>
        </div>
        <div className="px-5 py-3">
          <CreateVariableForm
            envId={env.id}
            onCreated={() => {
              queryClient.invalidateQueries({ queryKey: ["environments", env.id, "variables"] });
              queryClient.invalidateQueries({ queryKey: ["environments"] });
            }}
          />
        </div>
        {variables.length > 0 && (
          <div className="divide-y divide-white/[0.06]">
            {variables.map((v) => (
              <VariableRow
                key={v.id}
                envId={env.id}
                variable={v}
                canReveal={canReveal}
                onChanged={() => {
                  queryClient.invalidateQueries({ queryKey: ["environments", env.id, "variables"] });
                  queryClient.invalidateQueries({ queryKey: ["environments"] });
                }}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function CreateVariableForm({ envId, onCreated }: { envId: string; onCreated: () => void }) {
  const [key, setKey] = useState("");
  const [value, setValue] = useState("");
  const [isSecret, setIsSecret] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/api/environments/${envId}/variables`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: key.trim(), value, isSecret }),
      });
      if (!res.ok) throw new Error((await res.json()).error ?? "Add failed");
      return res.json();
    },
    onSuccess: () => {
      setKey("");
      setValue("");
      setError(null);
      onCreated();
    },
    onError: (err: Error) => setError(err.message),
  });

  return (
    <div className="grid grid-cols-1 sm:grid-cols-[1fr_2fr_auto_auto] gap-2 items-start">
      <input
        type="text"
        placeholder="VAR_NAME"
        value={key}
        onChange={(e) => setKey(e.target.value.toUpperCase())}
        className="rounded-md bg-white/5 border border-white/10 px-3 py-2 text-sm text-white font-mono"
      />
      <input
        type={isSecret ? "password" : "text"}
        placeholder="value"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        className="rounded-md bg-white/5 border border-white/10 px-3 py-2 text-sm text-white font-mono"
      />
      <label className="flex items-center gap-1.5 text-xs text-slate-300 px-2">
        <input
          type="checkbox"
          checked={isSecret}
          onChange={(e) => setIsSecret(e.target.checked)}
          className="rounded border-white/20 bg-white/5"
        />
        Secret
      </label>
      <button
        type="button"
        onClick={() => create.mutate()}
        disabled={!key.trim() || !value || create.isPending}
        className="rounded-md bg-cyan-500 px-3 py-2 text-xs font-medium text-white disabled:opacity-50"
      >
        Add
      </button>
      {error && <p className="sm:col-span-4 text-xs text-rose-400">{error}</p>}
    </div>
  );
}

function VariableRow({
  envId,
  canReveal,
  variable,
  onChanged,
}: {
  envId: string;
  variable: EnvVar;
  canReveal: boolean;
  onChanged: () => void;
}) {
  const [revealed, setRevealed] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");

  const reveal = useMutation({
    mutationFn: async () => {
      const res = await fetch(
        `/api/environments/${envId}/variables/${variable.id}/reveal`,
        { method: "POST" },
      );
      if (!res.ok) throw new Error((await res.json()).error ?? "Failed to reveal");
      return res.json() as Promise<{ value: string }>;
    },
    onSuccess: (data) => setRevealed(data.value),
  });

  const update = useMutation({
    mutationFn: async (body: { value?: string; isSecret?: boolean }) => {
      const res = await fetch(`/api/environments/${envId}/variables/${variable.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error((await res.json()).error ?? "Update failed");
    },
    onSuccess: () => {
      setEditing(false);
      setRevealed(null);
      onChanged();
    },
  });

  const remove = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/api/environments/${envId}/variables/${variable.id}`, {
        method: "DELETE",
      });
      if (!res.ok && res.status !== 204) throw new Error("Delete failed");
    },
    onSuccess: () => onChanged(),
  });

  const displayValue = variable.isSecret
    ? revealed ?? variable.preview ?? "••••••••"
    : variable.value ?? "";

  return (
    <div className="environment-variable px-5 py-3 flex items-center gap-3">
      <code className="text-xs font-mono text-cyan-300 min-w-[120px] truncate">{variable.key}</code>
      {editing ? (
        <input
          type={variable.isSecret ? "password" : "text"}
          aria-label={`New value for ${variable.key}`}
          placeholder="new value"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          className="flex-1 rounded-md bg-white/5 border border-white/10 px-2 py-1 text-xs text-white font-mono"
        />
      ) : (
        <code className="flex-1 text-xs font-mono text-slate-300 truncate">{displayValue}</code>
      )}
      {variable.isSecret && (
        <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[9px] font-semibold uppercase tracking-wider text-amber-300">
          Secret
        </span>
      )}
      {!editing ? (
        <>
          {canReveal && variable.isSecret && !revealed && (
            <button
              type="button"
              onClick={() => reveal.mutate()}
              className="text-xs text-slate-400 hover:text-cyan-300"
            >
              Reveal
            </button>
          )}
          {variable.isSecret && revealed && (
            <button
              type="button"
              onClick={() => setRevealed(null)}
              className="text-xs text-slate-400 hover:text-cyan-300"
            >
              Hide
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setDraft("");
              setEditing(true);
            }}
            className="text-xs text-slate-400 hover:text-cyan-300"
          >
            Edit
          </button>
          <button
            type="button"
            onClick={() => {
              if (confirm(`Delete ${variable.key}?`)) remove.mutate();
            }}
            className="text-xs text-slate-400 hover:text-rose-300"
          >
            Delete
          </button>
        </>
      ) : (
        <>
          <button
            type="button"
            onClick={() => update.mutate({ value: draft })}
            disabled={!draft || update.isPending}
            className="rounded-md bg-cyan-500 px-2 py-1 text-xs font-medium text-white disabled:opacity-50"
          >
            Save
          </button>
          <button
            type="button"
            onClick={() => setEditing(false)}
            className="text-xs text-slate-400"
          >
            Cancel
          </button>
        </>
      )}
    </div>
  );
}
