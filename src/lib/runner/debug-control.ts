import { normalizeExecutionParameters } from "../product-namespace";
import type { Page } from "playwright";
import { createHash } from "node:crypto";
import { prisma } from "../../server/db";
import { withRunClaimWrite } from "../../server/run-queue";
import { redactSnapshotText } from "../snapshots";
import { productMaskSelector } from "../product-mask";
import type { FlowStep } from "./types";

export type DebugState = {
  runId: string; mode: "paused" | "running" | "step" | "stopped"; breakpoints: string[];
  command?: { sequence: number; kind: "pause" | "resume" | "step" | "probe" | "stop"; selector?: string };
  acknowledged?: number; cursor?: { index: number; stepId: string; action: string; path?: string };
  screenshot?: string; probe?: { selector: string; count?: number; tags?: string[]; error?: string };
  pausedAt?: string; heartbeatAt?: string; error?: string;
  workerClaimHash?: string;
};

export function createRunDebugger(options: { runId: string; workspaceId: string; claimToken: string; secretValues: () => string[]; sensitiveSelectors?: () => string[] }) {
  const scope = { workspaceId: options.workspaceId, kind: "debug-session" };
  let sessionId: string | undefined, lastPausedKey = "";
  const mutate = async (change: (state: DebugState) => DebugState, status?: string) => {
    if (!sessionId) return;
    return withRunClaimWrite(options.runId, options.claimToken, async (tx) => {
      const record = await tx.labRecord.findFirst({ where: { id: sessionId, ...scope } });
      if (!record) throw new Error("Debug session is unavailable.");
      const state = change(JSON.parse(record.data));
      const changed = await tx.labRecord.updateMany({ where: { id: record.id, version: record.version, ...scope }, data: { data: JSON.stringify(state), ...(status ? { status } : {}), version: { increment: 1 } } });
      if (!changed.count) throw new Error("Debug control changed concurrently; retry the command.");
      return state;
    });
  };
  return {
    async checkpoint(page: Page | undefined, step: FlowStep, index: number, path?: string) {
      if (!sessionId) {
        const run = await prisma.run.findFirst({ where: { id: options.runId, workspaceId: options.workspaceId }, select: { parameters: true } });
        const overrides = run?.parameters ? normalizeExecutionParameters(JSON.parse(run.parameters)).__testimprint as { debugSessionId?: unknown } | undefined : undefined;
        const id = overrides?.debugSessionId;
        if (typeof id !== "string") return;
        const record = await prisma.labRecord.findFirst({ where: { id, ...scope } });
        if (!record || JSON.parse(record.data).runId !== options.runId) throw new Error("Debug session does not belong to this run.");
        sessionId = id;
      }
      const record = await prisma.labRecord.findFirst({ where: { id: sessionId, ...scope } });
      if (!record || record.expiresAt && record.expiresAt <= new Date()) throw new Error("Debug session expired.");
      const initial: DebugState = JSON.parse(record.data);
      const claimHash = createHash("sha256").update(options.claimToken).digest("hex");
      if (initial.workerClaimHash && initial.workerClaimHash !== claimHash) throw new Error("The debug worker was interrupted. Start a new debug session.");
      if (!initial.workerClaimHash) await mutate((state) => ({ ...state, workerClaimHash: claimHash }));
      const cursor = { index, stepId: step.id, action: step.action, ...(path ? { path } : {}) };
      const key = `${index}:${path || ""}`;
      let pause = initial.mode !== "running" || initial.breakpoints.includes(step.id);
      if (initial.command && initial.command.sequence > (initial.acknowledged || 0)) {
        if (initial.command.kind === "stop") throw new Error("Debug run stopped by its operator.");
        if (initial.command.kind === "pause") pause = true;
        if (initial.command.kind === "resume" || initial.command.kind === "step") {
          const mode = initial.command.kind === "step" ? "step" : "running";
          await mutate((state) => ({ ...state, mode, acknowledged: initial.command!.sequence }));
          return;
        }
      }
      if (!pause) return;
      await mutate((state) => ({ ...state, mode: "paused", cursor, pausedAt: new Date().toISOString(), ...(state.command?.kind === "pause" ? { acknowledged: state.command.sequence } : {}) }), "paused");
      if (page && lastPausedKey !== key) {
        const screenshot = await page.screenshot({ type: "jpeg", quality: 50, timeout: 5000, mask: [page.locator(`input[type="password"],[data-private],[data-sensitive],${productMaskSelector()}`), ...(options.sensitiveSelectors?.() || []).map((selector) => page.locator(selector))], maskColor: "#000000" }).catch(() => undefined);
        if (screenshot && screenshot.length < 1024 * 1024) await mutate((state) => ({ ...state, screenshot: `data:image/jpeg;base64,${screenshot.toString("base64")}` }));
        lastPausedKey = key;
      }
      const deadline = Date.now() + 5 * 60_000;
      while (true) {
        const current = await prisma.labRecord.findFirst({ where: { id: sessionId, ...scope } });
        if (!current || current.expiresAt && current.expiresAt <= new Date() || Date.now() > deadline) throw new Error("Paused debug session expired; the run was stopped.");
        const state: DebugState = JSON.parse(current.data), command = state.command;
        if (command && command.sequence > (state.acknowledged || 0)) {
          if (command.kind === "stop") { await mutate((value) => ({ ...value, mode: "stopped", acknowledged: command.sequence }), "stopped"); throw new Error("Debug run stopped by its operator."); }
          if (command.kind === "resume" || command.kind === "step") {
            await mutate((value) => ({ ...value, mode: command.kind === "step" ? "step" : "running", acknowledged: command.sequence, screenshot: undefined, probe: undefined }), "running");
            return;
          }
          if (command.kind === "probe") {
            const selector = command.selector || "";
            let result: DebugState["probe"];
            try {
              if (!page) throw new Error("This checkpoint has no browser page.");
              const matches = page.locator(selector);
              result = { selector, count: await matches.count(), tags: await matches.evaluateAll((elements) => elements.slice(0, 5).map((element) => element.tagName.toLowerCase())) };
            } catch (error) { result = { selector, error: redactSnapshotText(error instanceof Error ? error.message : "Invalid selector.", options.secretValues()).slice(0, 500) }; }
            await mutate((value) => ({ ...value, probe: result, acknowledged: command.sequence }));
          } else await mutate((value) => ({ ...value, acknowledged: command.sequence }));
        }
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
    },
    async close() {
      if (!sessionId) return;
      const run = await prisma.run.findUnique({ where: { id: options.runId }, select: { status: true, workerClaimToken: true } });
      if (run?.workerClaimToken && run.workerClaimToken !== options.claimToken) return;
      const record = await prisma.labRecord.findFirst({ where: { id: sessionId, ...scope } });
      if (!record) return;
      const state: DebugState = JSON.parse(record.data);
      await prisma.labRecord.updateMany({ where: { id: record.id, version: record.version, ...scope }, data: { status: run?.status || "finished", data: JSON.stringify({ ...state, mode: "stopped", screenshot: undefined }), version: { increment: 1 } } });
    },
  };
}
