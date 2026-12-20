import type { TestImprintClient } from "../client.js";
import type { ProjectList, ProjectCreate, ProjectUpdate, ProjectMove, ProjectCounts, ProjectMoveResult, ProjectResponse } from "../types.js";

export class ProjectsResource {
  constructor(private client: TestImprintClient) {}

  list(): Promise<ProjectList> {
    return this.client.request("GET", "/api/projects");
  }
  create(body: ProjectCreate): Promise<ProjectResponse> {
    return this.client.request("POST", "/api/projects", { body });
  }
  update(id: string, body: ProjectUpdate): Promise<ProjectResponse> {
    return this.client.request("PATCH", `/api/projects/${encodeURIComponent(id)}`, { body });
  }
  delete(id: string): Promise<{ moved: ProjectCounts }> {
    return this.client.request("DELETE", `/api/projects/${encodeURIComponent(id)}`);
  }
  move(body: ProjectMove): Promise<ProjectMoveResult> {
    return this.client.request("POST", "/api/projects/move", { body });
  }
}
