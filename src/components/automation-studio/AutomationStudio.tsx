import { useState } from "react";
import { useAuth } from "@/lib/auth";
import { Repository } from "./Repository";
import { Contracts, Inbox, Mocks } from "./Services";
import { CompareRuns, DependencyMap } from "./Evidence";

const tools = [
  ["Repository sync", Repository],
  ["API mocks", Mocks],
  ["Contracts", Contracts],
  ["Email & SMS", Inbox],
  ["Compare runs", CompareRuns],
  ["Dependencies", DependencyMap],
] as const;

export default function AutomationStudio() {
  const { user } = useAuth();
  const [selected, setSelected] = useState(0);
  const Panel = tools[selected][1];
  const workspace = user?.activeWorkspace;
  if (!workspace) return <p>Select a workspace to use automation tools.</p>;
  return <section aria-label="Automation tools" className="min-w-0 space-y-5 text-sm text-slate-400">
    <nav aria-label="Automation tools" className="work-tabs">
      {tools.map(([label], i) => <button type="button" key={label} aria-pressed={selected === i}
        onClick={() => setSelected(i)}>{label}</button>)}
    </nav>
    <Panel workspace={workspace} key={workspace.id} />
  </section>;
}
