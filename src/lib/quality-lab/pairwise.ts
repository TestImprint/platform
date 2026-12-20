import { pairwiseSchema, type PairwiseInput } from "./types";

/** Exhaustive feasible-pair discovery, deterministic greedy covering; never claims untested pairs. */
export function generatePairwise(raw: PairwiseInput) {
  const input = pairwiseSchema.parse(raw), names = new Set<string>();
  for (const factor of input.factors) { if (names.has(factor.name) || new Set(factor.values.map(v => JSON.stringify(v))).size !== factor.values.length) throw new Error("Factor names and their values must be distinct."); names.add(factor.name); }
  for (const exclusion of input.exclusions) { if (!Object.keys(exclusion).length) throw new Error("An exclusion must specify at least one factor."); for (const [key, value] of Object.entries(exclusion)) if (!input.factors.some(f => f.name === key && f.values.some(v => JSON.stringify(v) === JSON.stringify(value)))) throw new Error("An exclusion references an unknown factor or value."); }
  const combinations = input.factors.reduce((count, factor) => count * factor.values.length, 1); if (combinations > 50000) throw new Error("This matrix exceeds 50,000 candidate combinations; split the factors.");
  const candidates: Record<string, unknown>[] = [];
  function visit(index: number, row: Record<string, unknown>) { if (index === input.factors.length) { if (!input.exclusions.some(rule => Object.entries(rule).every(([key, value]) => JSON.stringify(row[key]) === JSON.stringify(value)))) candidates.push({ ...row }); return; } const factor = input.factors[index]; for (const value of factor.values) { row[factor.name] = value; visit(index + 1, row); } }
  visit(0, {}); if (!candidates.length) throw new Error("The constraints exclude every combination.");
  const pairs = (row: Record<string, unknown>) => input.factors.flatMap((left, i) => input.factors.slice(i + 1).map(right => JSON.stringify([left.name, row[left.name], right.name, row[right.name]])));
  const remaining = new Set<string>(); for (const row of candidates) for (const pair of pairs(row)) remaining.add(pair); const feasiblePairs = remaining.size, rows: Record<string, unknown>[] = []; let comparisons = 0;
  while (remaining.size) { let best: Record<string, unknown> | undefined, score = 0; for (const candidate of candidates) { if ((comparisons += input.factors.length * (input.factors.length - 1) / 2) > 20000000) throw new Error("Matrix computation budget exceeded; split the factor set."); const count = pairs(candidate).filter(pair => remaining.has(pair)).length; if (count > score) { score = count; best = candidate; } } if (!best || rows.length >= input.maxRows) throw new Error("The row limit cannot cover all feasible pairs; increase maxRows."); rows.push(best); for (const pair of pairs(best)) remaining.delete(pair); }
  return { schemaVersion: 1, rows, feasiblePairs, coveredPairs: feasiblePairs, candidateCount: candidates.length, constraints: input.exclusions, complete: true, algorithm: "deterministic feasible-pair greedy cover" };
}
