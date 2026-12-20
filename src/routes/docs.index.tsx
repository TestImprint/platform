import { createFileRoute } from "@tanstack/react-router";
import DocsHome from "@/components/DocsHome";

export const Route = createFileRoute("/docs/")({
  component: DocsIndex,
});

function DocsIndex() {
  return <DocsHome />;
}
