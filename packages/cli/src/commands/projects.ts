import { createApiClient, type ApiClient } from "../api.js";
import { resolveConfig } from "../config.js";
import { info, table } from "../output.js";

type Item = { id: string; name: string };

async function list(client: ApiClient) {
  return (await client.request<{ projects: Item[] }>("/api/projects")).projects;
}

export async function projectQuery(client: ApiClient, value?: string) {
  const query = new URLSearchParams();
  if (value === undefined) return query;
  const projects = await list(client);
  const project = projects.find(item => item.id === value.trim())
    ?? projects.find(item => item.name.toLowerCase() === value.trim().toLowerCase());
  if (!project && value !== "none") throw new Error(`Unknown project. Available projects: ${projects.map(item => item.name).join(", ") || "none"}.`);
  query.set("projectId", project?.id ?? "none");
  return query;
}

export async function projectsListCommand(opts: { api?: string }) {
  const projects = await list(createApiClient(resolveConfig({ apiUrl: opts.api })));
  info(table(projects, [{ key: "id", label: "ID" }, { key: "name", label: "Project" }]));
}
