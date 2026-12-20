import { createFileRoute, useParams } from "@tanstack/react-router";
import DocsContent from "@/components/DocsContent";

export const Route = createFileRoute("/docs/$slug")({
  component: DocsPage,
});

function DocsPage() {
  const { slug } = useParams({ from: "/docs/$slug" });
  return <DocsContent slug={slug} />;
}
