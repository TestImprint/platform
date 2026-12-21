export type ProjectId = string | null | undefined;
export type Counts = {
  tests: number;
  suites: number;
  testCases: number;
  releases: number;
  testPlanTemplates: number;
  requirements: number;
};
export type Project = { id: string; name: string; description: string; updatedAt: string; counts: Counts };
export type ProjectList = { projects: Project[]; unassigned: Counts };
export type ProjectItems = "flowIds" | "suiteIds" | "testCaseIds" | "releaseIds" | "requirementIds";

export function inProject(url: string, projectId: ProjectId) {
  if (projectId === undefined) return url;
  return url + (url.includes("?") ? "&" : "?") + "projectId=" + encodeURIComponent(projectId ?? "none");
}
