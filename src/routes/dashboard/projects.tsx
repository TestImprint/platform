import { createFileRoute } from "@tanstack/react-router";
import { ManageProjects } from "@/components/ManageProjects";

export const Route = createFileRoute("/dashboard/projects")({
  validateSearch: (s: Record<string, unknown>): { create?: boolean } => (s.create === true ? { create: true } : {}),
  component: ProjectsPage,
});

function ProjectsPage() {
  const { create } = Route.useSearch();
  return <ManageProjects key={String(create)} create={create} />;
}
