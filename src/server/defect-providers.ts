import type { DefectProvider } from "../lib/defects/types";

export type DefectConfig = Record<string, string>;
export type RemoteIssue = { id: string; key: string; url: string; status: string; state: "open" | "closed" };
export class DefectProviderError extends Error {
  constructor(message: string, public definite = false) { super(message); }
}
type Transport = typeof fetch;
type Connection = { provider: string; config: string };
type ClickUpStatus = { status: string; type: string };
type ClickUpList = { id: string | number; name: string; archived?: boolean; statuses?: ClickUpStatus[] };
type ClickUpTask = {
  id: string; custom_id?: string | null; list: { id: string | number }; status: ClickUpStatus;
  description?: string; text_content?: string;
};
const clickUpTaskId = /^[a-zA-Z0-9_-]{1,128}$/;
const clickUpOpenTypes = ["open", "custom", "active", "unstarted"];
const fields = "id identifier url state { name type }";

export function validateDefectConfig(provider: DefectProvider, raw: Record<string, unknown>): DefectConfig {
  const value = (key: string, required = true) => {
    const text = typeof raw[key] === "string" ? raw[key].trim() : "";
    if ((required && !text) || text.length > 500 || /[\r\n]/.test(text)) throw new DefectProviderError(`Invalid ${key}.`, true);
    return text;
  };
  if (provider === "github") {
    const repo = value("repo");
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) throw new DefectProviderError("Repository must be owner/name.", true);
    return { repo };
  }
  if (provider === "clickup") {
    if (Object.keys(raw).some((key) => !["listId", "reopenStatus"].includes(key))) throw new DefectProviderError("Only List ID and reopen status are supported for ClickUp.", true);
    const listId = value("listId");
    if (!/^[1-9]\d{0,19}$/.test(listId)) throw new DefectProviderError("Enter the numeric ClickUp List ID.", true);
    const reopenStatus = value("reopenStatus", false);
    if ((raw.reopenStatus !== undefined && typeof raw.reopenStatus !== "string") || reopenStatus.length > 100 || /\p{Cc}/u.test(reopenStatus)) throw new DefectProviderError("Enter a valid ClickUp status name.", true);
    return { listId, reopenStatus };
  }
  if (provider === "linear") {
    const teamId = value("teamId");
    const reopenStateId = value("reopenStateId", false);
    if (![teamId, reopenStateId].filter(Boolean).every((id) => /^[a-f0-9-]{36}$/i.test(id))) throw new DefectProviderError("Linear team and workflow state must be UUIDs.", true);
    return { teamId, reopenStateId };
  }
  let url: URL;
  try { url = new URL(value("siteUrl")); } catch { throw new DefectProviderError("Use a valid Jira Cloud site URL.", true); }
  if (url.protocol !== "https:" || !/^[a-z0-9-]+\.atlassian\.net$/i.test(url.hostname) || url.port || url.username || url.password || !["", "/"].includes(url.pathname) || url.search || url.hash) throw new DefectProviderError("Use your HTTPS Jira Cloud site (https://company.atlassian.net).", true);
  const projectKey = value("projectKey");
  const email = value("email");
  if (!/^[A-Z][A-Z0-9_]{1,30}$/.test(projectKey) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new DefectProviderError("Provide a Jira project key and account email.", true);
  const reopenTransitionId = value("reopenTransitionId", false);
  if (reopenTransitionId && !/^\d+$/.test(reopenTransitionId)) throw new DefectProviderError("Jira transition ID must be numeric.", true);
  return { siteUrl: url.origin, projectKey, email, issueType: value("issueType", false) || "Bug", reopenTransitionId };
}

export function defectProvider(connection: Connection, token: string, transport: Transport = fetch) {
  const provider = connection.provider as DefectProvider;
  const config = validateDefectConfig(provider, JSON.parse(connection.config));
  const base = provider === "github" ? "https://api.github.com" : provider === "linear" ? "https://api.linear.app" : provider === "clickup" ? "https://api.clickup.com/api/v2" : config.siteUrl;
  const authorization = provider === "jira" ? `Basic ${Buffer.from(`${config.email}:${token}`).toString("base64")}` : provider === "github" ? `Bearer ${token}` : token;
  async function request<T = any>(path: string, method = "GET", body?: unknown): Promise<T> {
    let response: Response;
    try {
      response = await transport(`${base}${path}`, { method, redirect: "error", signal: AbortSignal.timeout(12_000), headers: {
        Authorization: authorization, Accept: "application/json", "Content-Type": "application/json",
        ...(provider === "github" ? { "X-GitHub-Api-Version": "2022-11-28" } : {}),
      }, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch { throw new DefectProviderError(`${provider} did not confirm the request. Check the connection and refresh its status.`); }
    if (!response.ok) {
      const definite = response.status >= 400 && response.status < 500 && ![408, 409].includes(response.status);
      if (provider === "clickup") throw new DefectProviderError(`ClickUp rejected the request (${response.status}). Check the API token, List permissions and required custom fields.`, definite);
      throw new DefectProviderError(`${provider} rejected the request (${response.status}). Check credentials, permissions, and project settings.`, definite);
    }
    if (response.status === 204) return undefined as T;
    const text = await response.text();
    if (text.length > 2_000_000) throw new DefectProviderError("Tracker response exceeded the size limit.");
    try { return JSON.parse(text) as T; } catch { throw new DefectProviderError("Tracker returned an invalid response."); }
  }
  async function gql(query: string, variables: Record<string, unknown> = {}) {
    const result = await request("/graphql", "POST", { query, variables });
    if (result.errors?.length || !result.data) throw new DefectProviderError("Linear could not complete the request. Check the team, token permissions, and workflow settings.", query.trim().startsWith("query"));
    return result.data;
  }
  function github(issue: any): RemoteIssue {
    if (!Number.isInteger(issue.number) || typeof issue.html_url !== "string") throw new DefectProviderError("GitHub returned an invalid issue.");
    return { id: String(issue.number), key: `${config.repo}#${issue.number}`, url: `https://github.com/${config.repo}/issues/${issue.number}`, status: issue.state === "closed" ? "Closed" : "Open", state: issue.state === "closed" ? "closed" : "open" };
  }
  function linear(issue: any): RemoteIssue {
    if (!issue?.id || !issue?.identifier || typeof issue?.url !== "string" || !/^https:\/\/linear\.app\//.test(issue.url)) throw new DefectProviderError("Linear returned an invalid issue.");
    return { id: issue.id, key: issue.identifier, url: issue.url, status: issue.state?.name || "Unknown", state: ["completed", "canceled"].includes(issue.state?.type) ? "closed" : "open" };
  }
  function jira(issue: any): RemoteIssue {
    if (!/^[A-Z][A-Z0-9_]*-\d+$/.test(issue.key) || !issue.id) throw new DefectProviderError("Jira returned an invalid issue.");
    return { id: String(issue.id), key: issue.key, url: `${config.siteUrl}/browse/${issue.key}`, status: issue.fields?.status?.name || "Open", state: issue.fields?.status?.statusCategory?.key === "done" ? "closed" : "open" };
  }
  function matchesList(id: unknown) {
    return id === config.listId || (Number.isSafeInteger(id) && String(id) === config.listId);
  }
  async function clickUpList() {
    const list = await request<ClickUpList>(`/list/${config.listId}`);
    if (!matchesList(list?.id) || list.archived) throw new DefectProviderError("ClickUp did not return the configured active List.", true);
    let reopenStatus: string | undefined;
    if (config.reopenStatus) {
      const matches = Array.isArray(list.statuses) ? list.statuses.filter((status) =>
        typeof status?.status === "string" && status.status.trim().toLowerCase() === config.reopenStatus.toLowerCase()) : [];
      if (matches.length !== 1 || !clickUpOpenTypes.includes(matches[0].type)) {
        throw new DefectProviderError("Choose an open or active reopen status from this ClickUp List.", true);
      }
      reopenStatus = matches[0].status;
    }
    const name = typeof list.name === "string" && list.name && !list.name.includes(token) ? list.name.slice(0, 200) : `ClickUp List ${config.listId}`;
    return { name, reopenStatus };
  }
  function clickUp(task: ClickUpTask, expectedId?: string): RemoteIssue {
    if (typeof task?.id !== "string" || !clickUpTaskId.test(task.id) || task.id.includes(token) || (expectedId !== undefined && task.id !== expectedId)) throw new DefectProviderError("ClickUp returned an invalid task ID.");
    if (!matchesList(task.list?.id)) throw new DefectProviderError("This task does not belong to the configured ClickUp List.");
    const status = task.status?.status;
    const closed = ["done", "closed"].includes(task.status?.type);
    if (typeof status !== "string" || !status.trim() || status.length > 100 || status.includes(token) || (!closed && !clickUpOpenTypes.includes(task.status.type))) throw new DefectProviderError("ClickUp returned an invalid task status.");
    const key = typeof task.custom_id === "string" && clickUpTaskId.test(task.custom_id) && !task.custom_id.includes(token) ? task.custom_id : task.id;
    return { id: task.id, key, url: `https://app.clickup.com/t/${task.id}`, status, state: closed ? "closed" : "open" };
  }
  return {
    async verify() {
      if (provider === "clickup") return (await clickUpList()).name;
      if (provider === "github") { const repo = await request(`/repos/${config.repo}`); if (repo.has_issues === false) throw new DefectProviderError("Issues are disabled for this repository.", true); return repo.full_name || config.repo; }
      if (provider === "linear") { const data = await gql("query DefectTeam($id: String!) { team(id: $id) { id name } }", { id: config.teamId }); return data.team.name; }
      const project = await request(`/rest/api/3/project/${encodeURIComponent(config.projectKey)}`); return project.name || config.projectKey;
    },
    async find(id: string, marker: string, createdAt?: Date): Promise<RemoteIssue | null> {
      if (provider === "clickup") {
        // ClickUp returns 100 tasks per page. Bound reads below the link lease
        // and allow for clock skew between the appliance and the tracker.
        const query = new URLSearchParams({ include_closed: "true", order_by: "created" });
        if (createdAt) query.set("date_created_gt", String(createdAt.getTime() - 300_000));
        let match: RemoteIssue | null = null;
        for (let page = 0; page < 5; page++) {
          query.set("page", String(page));
          const result = await request<{ tasks: ClickUpTask[]; last_page?: boolean }>(`/list/${config.listId}/task?${query}`);
          if (!Array.isArray(result?.tasks)) throw new DefectProviderError("ClickUp returned an invalid task list.");
          for (const task of result.tasks) {
            if (![task?.description, task?.text_content].some((text) => typeof text === "string" && text.split(/\r?\n/).some((line) => line.trim() === marker))) continue;
            const found = clickUp(task);
            if (match && found.id !== match.id) throw new DefectProviderError("Multiple ClickUp tasks match this failure. Check the List before refreshing.");
            match = found;
          }
          if (result.last_page === true || (result.last_page === undefined && result.tasks.length < 100)) break;
        }
        return match;
      }
      if (provider === "github") {
        const result = await request(`/search/issues?q=${encodeURIComponent(`repo:${config.repo} is:issue in:body "${marker}"`)}&per_page=10`);
        const issue = result.items?.find((item: any) => typeof item.body === "string" && item.body.includes(marker));
        return issue ? github(issue) : null;
      }
      if (provider === "linear") {
        const data = await gql(`query FindDefect($id: ID!) { issues(filter: { id: { eq: $id } }, includeArchived: true, first: 1) { nodes { ${fields} } } }`, { id });
        return data.issues.nodes[0] ? linear(data.issues.nodes[0]) : null;
      }
      const search = await request(`/rest/api/3/search/jql?jql=${encodeURIComponent(`project = "${config.projectKey}" AND labels = "${marker}"`)}&fields=status&maxResults=2`);
      return search.issues?.[0] ? jira(search.issues[0]) : null;
    },
    async create(id: string, marker: string, title: string, description: string): Promise<RemoteIssue> {
      if (provider === "clickup") {
        const task = await request<ClickUpTask>(`/list/${config.listId}/task`, "POST", { name: title, description, check_required_custom_fields: true });
        return clickUp(task);
      }
      if (provider === "github") return github(await request(`/repos/${config.repo}/issues`, "POST", { title, body: description }));
      if (provider === "linear") {
        const data = await gql(`mutation CreateDefect($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { ${fields} } } }`, { input: { id, teamId: config.teamId, title, description } });
        return linear(data.issueCreate.issue);
      }
      const created = await request("/rest/api/3/issue", "POST", { fields: {
        project: { key: config.projectKey }, issuetype: { name: config.issueType }, summary: title, labels: [marker],
        description: { type: "doc", version: 1, content: description.split("\n").map((text) => ({ type: "paragraph", content: text ? [{ type: "text", text }] : [] })) },
      } });
      return jira(created);
    },
    async get(id: string): Promise<RemoteIssue> {
      if (provider === "clickup") {
        if (!clickUpTaskId.test(id)) throw new DefectProviderError("Invalid ClickUp task ID.", true);
        return clickUp(await request<ClickUpTask>(`/task/${id}`), id);
      }
      if (provider === "github") return github(await request(`/repos/${config.repo}/issues/${encodeURIComponent(id)}`));
      if (provider === "linear") { const data = await gql(`query GetDefect($id: String!) { issue(id: $id) { ${fields} } }`, { id }); return linear(data.issue); }
      return jira(await request(`/rest/api/3/issue/${encodeURIComponent(id)}?fields=status`));
    },
    async reopen(id: string): Promise<RemoteIssue> {
      // Always check the current task (including its home List) before a write.
      const current = await this.get(id);
      if (current.state !== "closed") return current;
      if (provider === "clickup") {
        if (!config.reopenStatus) throw new DefectProviderError("Configure a ClickUp reopen status before reopening tasks.", true);
        const { reopenStatus } = await clickUpList();
        const updated = clickUp(await request<ClickUpTask>(`/task/${id}`, "PUT", { status: reopenStatus }), id);
        if (updated.state !== "open" || updated.status.toLowerCase() !== reopenStatus?.toLowerCase()) throw new DefectProviderError("ClickUp did not confirm the reopen status. Refresh this task.");
        return updated;
      }
      if (provider === "github") return github(await request(`/repos/${config.repo}/issues/${encodeURIComponent(id)}`, "PATCH", { state: "open", state_reason: "reopened" }));
      if (provider === "linear") {
        if (!config.reopenStateId) throw new DefectProviderError("Configure an open Linear workflow state before reopening issues.", true);
        const data = await gql("query ReopenState($id: String!) { team(id: $id) { states { nodes { id type } } } }", { id: config.teamId });
        if (!data.team.states.nodes.some((state: any) => state.id === config.reopenStateId && !["completed", "canceled"].includes(state.type))) throw new DefectProviderError("Configured Linear reopen state is not an open state in this team.", true);
        const updated = await gql(`mutation ReopenDefect($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { issue { ${fields} } } }`, { id, input: { stateId: config.reopenStateId } });
        return linear(updated.issueUpdate.issue);
      }
      if (!config.reopenTransitionId) throw new DefectProviderError("Configure a Jira reopen transition before reopening issues.", true);
      const options = await request(`/rest/api/3/issue/${encodeURIComponent(id)}/transitions`);
      if (!options.transitions?.some((transition: any) => transition.id === config.reopenTransitionId && transition.to?.statusCategory?.key !== "done")) throw new DefectProviderError("Configured Jira reopen transition is unavailable or does not lead to an open state.", true);
      await request(`/rest/api/3/issue/${encodeURIComponent(id)}/transitions`, "POST", { transition: { id: config.reopenTransitionId } });
      return this.get(id);
    },
  };
}
