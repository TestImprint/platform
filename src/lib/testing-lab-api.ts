import { fetchJson } from "./fetch-json";
import type { FlowStep } from "./runner/types";

export async function getLabFlow(id: string) {
  const raw = await fetchJson<{ id: string; name: string; source: string; steps: string | FlowStep[]; networkMocks: string | unknown[] }>(`/api/flows/${id}`);
  const steps: FlowStep[] = typeof raw.steps === "string" ? JSON.parse(raw.steps) : raw.steps;
  const networkMocks: unknown[] = typeof raw.networkMocks === "string" ? JSON.parse(raw.networkMocks) : raw.networkMocks;
  if (!Array.isArray(steps) || !Array.isArray(networkMocks)) throw new Error("This flow has an invalid execution definition.");
  return { ...raw, steps, networkMocks };
}
