/**
 * Visual styling for the `Flow.source` field across lists and detail pages.
 * External-framework sources (playwright, cypress, jest, …) come from the
 * `/api/import` reporter ingest path.
 */
export const FLOW_SOURCE_STYLES: Record<string, string> = {
  // Native sources
  extension: "bg-emerald-500/10 text-emerald-300 border border-emerald-500/20",
  cloud: "bg-cyan-500/10 text-cyan-300 border border-cyan-500/20",
  web: "bg-purple-500/10 text-purple-300 border border-purple-500/20",
  // External-framework sources (CI imports)
  playwright: "bg-amber-500/10 text-amber-300 border border-amber-500/20",
  cypress: "bg-lime-500/10 text-lime-300 border border-lime-500/20",
  jest: "bg-rose-500/10 text-rose-300 border border-rose-500/20",
  mocha: "bg-yellow-500/10 text-yellow-300 border border-yellow-500/20",
  vitest: "bg-violet-500/10 text-violet-300 border border-violet-500/20",
  pest: "bg-pink-500/10 text-pink-300 border border-pink-500/20",
  phpunit: "bg-blue-500/10 text-blue-300 border border-blue-500/20",
  junit: "bg-orange-500/10 text-orange-300 border border-orange-500/20",
  appium: "bg-indigo-500/10 text-indigo-300 border border-indigo-500/20",
  custom: "bg-slate-500/10 text-slate-300 border border-slate-500/20",
};

const FALLBACK = "bg-white/5 text-slate-400 border border-white/10";

export function flowSourceClass(source: string | undefined | null): string {
  if (!source) return FALLBACK;
  return FLOW_SOURCE_STYLES[source] || FALLBACK;
}
