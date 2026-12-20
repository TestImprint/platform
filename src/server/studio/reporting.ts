import { getFields, loadCases } from "../case-library/store";
import { createHash } from "node:crypto";
import { Resend } from "resend";
import type { Card } from "../../lib/team-studio";
import { postJsonSafely } from "../outbound-http";
import { memberAccess } from "../authorization";
import { getReleaseDetail } from "../release-planning";
import { prisma } from "../db";

export const subscription = "studio.releaseSchedule";
export const portal = "studio.releasePortal";
export const channels = ["slack", "discord", "email", "generic"];
export const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");

export async function score(workspaceId: string, releaseId: string) {
  const release = await getReleaseDetail(workspaceId, releaseId);
  const r = release.readiness;
  const failed = r.failed || 0,
    blocked = r.blocked || 0,
    stale = r.stale || 0;
  const card: Card = {
    title: release.name,
    time: new Date().toISOString(),
    ready: r.ready,
    total: r.total,
    passed: r.passed,
    failed,
    blocked,
    stale,
    other: r.total - r.passed - failed - blocked - stale,
    requirements: r.requirements,
    gaps: r.uncoveredRequirements,
  };
  const plans = release.plans.flatMap((p) =>
    p.readiness
      ? [
          {
            id: p.id,
            name: p.name,
            total: p.readiness.total,
            passed: p.readiness.passed,
          },
        ]
      : [],
  );
  const gaps = release.requirements
    .filter((q) => q.coverage.status !== "passed")
    .map((q) => ({
      id: q.id,
      key: q.key,
      title: q.title,
      status: q.coverage.status,
    }));
  const linked = await prisma.testPlanCase.findMany({
    where: {
      testPlanId: { in: plans.map((p) => p.id) },
      testPlan: { workspaceId },
    },
    select: { testCaseId: true },
  });
  const ids = [
    ...new Set(linked.flatMap((e) => (e.testCaseId ? [e.testCaseId] : []))),
  ];
  const cases = ids.length
    ? await loadCases(
        prisma,
        workspaceId,
        await getFields(prisma, workspaceId),
        ids,
      )
    : [];
  const reviews = cases
    .map((item) => item.summary)
    .filter((item) => item.review.stage === "review")
    .map(({ id, title }) => ({ id, title }));
  return { card, plans, gaps, reviews };
}

export function reportText(c: Card) {
  return [
    c.title.replace(/[\r\n<>@]/g, " "),
    c.ready ? "Ready for review" : "Not ready",
    c.passed + " of " + c.total + " checks passed",
    c.failed +
      " failed · " +
      c.blocked +
      " blocked · " +
      c.stale +
      " stale · " +
      c.other +
      " remaining",
    c.gaps + " of " + c.requirements + " requirements without passing coverage",
    c.time,
  ].join("\n");
}
export function destinationKey(target: { type: string; url: string }) {
  return digest(target.type + " " + target.url);
}

type Target = { type: string; url: string };
async function dispatch(target: Target, card: Card) {
  const text = reportText(card);
  if (target.type === "email") {
    if (!process.env.RESEND_API_KEY) throw new Error("Missing email setup");
    const result = await new Resend(process.env.RESEND_API_KEY).emails.send({
      from: process.env.EMAIL_FROM ?? "TestImprint <onboarding@resend.dev>",
      to: target.url,
      subject: "TestImprint release report",
      text,
    });
    if (result.error) throw new Error("Provider declined");
  } else {
    const payload =
      target.type === "discord"
        ? { content: text, allowed_mentions: { parse: [] } }
        : target.type === "slack"
          ? { text, mrkdwn: false }
          : { event: "release.summary", card };
    if (!(await postJsonSafely(target.url, JSON.stringify(payload))).ok)
      throw new Error("Delivery failed");
  }
}

// Commit the next due date before sending. A provider timeout is ambiguous,
// so a paused schedule needs review instead of a second automatic delivery.
export async function sendDueReports(now = new Date(), send = dispatch) {
  const jobs = await prisma.labRecord.findMany({
    where: { kind: subscription, status: "scheduled", expiresAt: { lte: now } },
    orderBy: { expiresAt: "asc" },
    take: 10,
  });
  for (const job of jobs) {
    const data = JSON.parse(job.data);
    const workspaceId = job.workspaceId;
    const claim = {
      id: job.id,
      workspaceId,
      kind: subscription,
      version: job.version,
      status: "scheduled",
    };
    const result = await prisma.labRecord.updateMany({
      where: claim,
      data: {
        status: "sending",
        version: { increment: 1 },
        expiresAt: new Date(
          job.expiresAt!.getTime() +
            (1 +
              Math.floor(
                (now.getTime() - job.expiresAt!.getTime()) /
                  (data.days * 86400000),
              )) *
              data.days *
              86400000,
        ),
      },
    });
    if (!result.count) continue;
    let ok = false;
    try {
      if (!job.createdById) throw new Error("Missing author");
      const [actor, target] = await Promise.all([
        prisma.workspaceMember.findFirst({
          where: { workspaceId, userId: job.createdById! },
        }),
        prisma.integration.findFirst({
          where: {
            id: data.target,
            workspaceId,
            enabled: true,
            type: { in: channels },
          },
        }),
      ]);
      const permissions = actor && memberAccess(actor).permissions;
      if (
        !permissions?.includes("schedules:manage") ||
        !permissions.includes("integrations:manage") ||
        !target ||
        data.pin !== destinationKey(target) ||
        !job.parentId
      )
        throw new Error("Review access");
      const { card } = await score(workspaceId, job.parentId);
      await send(target, card);
      ok = true;
    } catch {
      /* no provider details in delivery history */
    }
    await prisma.labRecord.updateMany({
      where: { ...claim, status: "sending", version: job.version + 1 },
      data: {
        status: ok ? "scheduled" : "paused",
        data: JSON.stringify({
          ...data,
          last:
            (ok ? "Delivered " : "Check delivery and configuration · ") +
            now.toISOString(),
        }),
      },
    });
    await prisma.auditEvent.create({
      data: {
        workspaceId,
        action: ok ? "release.report.sent" : "release.report.paused",
        targetType: "release",
        targetId: job.parentId,
      },
    });
  }
}
