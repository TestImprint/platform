import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "../db";
import type { Budget, Rate, UsageRow, Usage } from "../../lib/ai-studio";
import type { AIConfig } from "./config";

type Pending = { tokens: number; dollars: number; expires: number };
type Ledger = { rows: UsageRow[]; pending: Record<string, Pending> };
type TokenReport = { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null; prompt_tokens?: number; completion_tokens?: number };
const budgetKind = "ai-spend-controls";
const usageKind = "ai-usage-month";
export class BudgetError extends Error {}
const period = () => new Date().toISOString().slice(0, 7);
const estimate = (data: unknown) => Math.ceil(Buffer.byteLength(JSON.stringify(data) ?? "") / 3);
const cost = (rate: Rate | undefined, input: number, output: number) =>
  rate ? (input * rate.input + output * rate.output) / 1_000_000 : 0;

async function settings(tx: Prisma.TransactionClient, workspaceId: string) {
  const row = await tx.labRecord.findFirst({ where: { id: budgetKind + workspaceId, workspaceId, kind: budgetKind } });
  const budget: Budget = row ? JSON.parse(row.data) : { tokenLimit: 0, dollarLimit: 0, rates: {} };
  return { budget, version: row?.version ?? 0 };
}

export async function updateBudget(workspaceId: string, userId: string, budget: Budget, version: number) {
  const id = budgetKind + workspaceId;
  await prisma.$transaction(async tx => {
    const current = await settings(tx, workspaceId);
    if (current.version !== version) throw new BudgetError("Budget changed. Reload before saving.");
    const data = JSON.stringify(budget);
    if (!version) await tx.labRecord.create({ data: { workspaceId, id, kind: budgetKind, name: "AI budget", data, createdById: userId } });
    else await tx.labRecord.update({ where: { id, workspaceId, version }, data: { data, version: { increment: 1 } } });
    await tx.auditEvent.create({ data: { workspaceId, actorId: userId, action: "ai.budget", targetType: "ai", targetId: id } });
  });
}

async function read(tx: Prisma.TransactionClient, workspaceId: string, month: string) {
  const id = usageKind + workspaceId + month;
  const record = await tx.labRecord.findFirst({ where: { id, workspaceId, kind: usageKind } });
  const ledger: Ledger = record ? JSON.parse(record.data) : { rows: [], pending: {} };
  let reserved = 0, reservedDollars = 0;
  for (const [key, pending] of Object.entries(ledger.pending)) {
    if (pending.expires < Date.now()) delete ledger.pending[key];
    else { reserved += pending.tokens; reservedDollars += pending.dollars; }
  }
  return { id, ledger, reserved, reservedDollars };
}

export async function usage(workspaceId: string): Promise<Usage> {
  const month = period();
  const { ledger, reserved, reservedDollars } = await read(prisma, workspaceId, month);
  return { period: month, rows: ledger.rows, reserved, reservedDollars, ...await settings(prisma, workspaceId) };
}

// Reserve estimated input and the entire output allowance in a short
// transaction. No database locks span a provider request.
export async function meter<T extends { usage?: TokenReport | null }>(
  config: AIConfig, input: unknown, maxOutput: number, request: () => Promise<T>,
): Promise<T> {
  const { workspaceId, provider, model } = config;
  if (!workspaceId) return request();
  const month = period();
  const key = randomUUID();
  const inputGuess = estimate(input);
  const rate = await prisma.$transaction(async tx => {
    const { budget } = await settings(tx, workspaceId);
    const { id, ledger, reserved, reservedDollars } = await read(tx, workspaceId, month);
    const rate = budget.rates[provider];
    const tokens = inputGuess + maxOutput;
    const dollars = cost(rate, inputGuess, maxOutput);
    const used = ledger.rows.reduce((a, row) => a + row.input + row.output, 0);
    const spent = ledger.rows.reduce((a, row) => a + row.dollars, 0);
    if (budget.dollarLimit && !rate) throw new BudgetError("Set this provider's rates in AI usage before generating.");
    if ((budget.tokenLimit && used + reserved + tokens > budget.tokenLimit)
      || (budget.dollarLimit && spent + reservedDollars + dollars > budget.dollarLimit)) {
      throw new BudgetError("This request would exceed the monthly AI budget. Review the workspace limits.");
    }
    ledger.pending[key] = { tokens, dollars, expires: Date.now() + 5 * 60_000 };
    const data = JSON.stringify(ledger);
    await tx.labRecord.upsert({ where: { id }, create: { id, workspaceId, kind: usageKind, name: month, data },
      update: { data, version: { increment: 1 } } });
    return rate;
  });
  let result: T | undefined;
  try {
    result = await request();
    return result;
  } finally {
    const raw = result?.usage;
    const providedIn = raw?.prompt_tokens ?? raw?.input_tokens;
    const providedOut = raw?.completion_tokens ?? raw?.output_tokens;
    const tokens = (n: number | null | undefined) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
    const actual = tokens(providedIn) && tokens(providedOut);
    const inputCount = actual ? Number(providedIn) + (tokens(raw?.cache_read_input_tokens) ? Number(raw?.cache_read_input_tokens) : 0)
      + (tokens(raw?.cache_creation_input_tokens) ? Number(raw?.cache_creation_input_tokens) : 0) : result ? inputGuess : 0;
    const outputCount = actual ? Number(providedOut) : result ? estimate(result) : 0;
    await prisma.$transaction(async tx => {
      const { id, ledger } = await read(tx, workspaceId, month);
      delete ledger.pending[key];
      const row = ledger.rows.find(r => r.provider === provider && r.model === model) ?? {
        provider, model, input: 0, output: 0, requests: 0, failures: 0, estimated: 0, dollars: 0, unpriced: 0,
      };
      if (!ledger.rows.includes(row)) ledger.rows.push(row);
      row.requests++;
      if (!result) row.failures++;
      else if (!actual) row.estimated++;
      row.input += inputCount;
      row.output += outputCount;
      if (result && !rate) row.unpriced++;
      row.dollars += cost(rate, inputCount, outputCount);
      await tx.labRecord.update({ where: { id, workspaceId }, data: { data: JSON.stringify(ledger), version: { increment: 1 } } });
    });
  }
}
