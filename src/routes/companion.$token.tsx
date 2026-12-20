import { createFileRoute } from "@tanstack/react-router";
import CompanionSession from "@/components/testing-lab/CompanionSession";
export const Route = createFileRoute("/companion/$token")({ component: CompanionPage });
function CompanionPage() { const { token } = Route.useParams(); return <CompanionSession token={token} />; }
