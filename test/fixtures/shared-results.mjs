export async function shareFixture(prisma) {
  const user = name => prisma.user.create({ data: {
    name, email: name.toLowerCase() + "@demo.example", emailVerified: new Date(), password: "", workspace: "Atlas",
  } });
  const owner = await user("Alex"), guest = await user("Riley"), outsider = await user("Noah");
  const workspace = await prisma.workspace.create({ data: {
    name: "Atlas", slug: "atlas", ownerId: owner.id,
    members: { create: [{ userId: owner.id, role: "owner" }, { userId: guest.id, role: "viewer" }] },
  } });
  const other = await prisma.workspace.create({ data: {
    name: "Outside", slug: "outside", ownerId: outsider.id, members: { create: { userId: outsider.id, role: "owner" } },
  } });
  const actor = { userId: owner.id, workspaceId: workspace.id };
  const suite = await prisma.suite.create({ data: { ...actor, name: "Storefront regression" } });
  const runs = [];
  const names = ["Guest checkout", "Apply a gift card", "Update delivery address", "Order confirmation"];
  for (const [i, name] of names.entries()) {
    const flow = await prisma.flow.create({ data: { ...actor, name, steps: "[]", stepCount: 3 } });
    const status = i === 0 ? "failed" : "passed";
    const run = await prisma.run.create({ data: {
      ...actor, suiteId: suite.id, flowId: flow.id, suiteBatchId: "purchase-batch", status,
      targetUrl: "https://sensitive.example.test/path?secret=fixture", environment: "sensitive-stage",
      duration: 13200 - i * 1800, finishedAt: new Date(),
      stepResults: { create: ["navigate", "input", "click"].map((action, stepIndex) => ({
        stepIndex, stepId: "stage-" + stepIndex, action, selector: "#sensitive-field",
        status: stepIndex === 2 ? status : "passed", duration: [4300, 1800, 7100][stepIndex],
        errorMessage: stepIndex === 2 && !i ? "sensitive-error" : null, screenshot: "sensitive-screenshot",
      })) },
    } });
    runs.push(run);
  }
  const run=runs[0];
  const {writeStepScreenshot}=await import("../../src/server/screenshot-storage.ts");
  const png=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=","base64");
  const stored=await writeStepScreenshot(workspace.id,run.id,2,png);
  await prisma.stepResult.updateMany({where:{runId:run.id,stepIndex:2},data:{screenshotPath:stored.relPath}});
  return { workspace, other, owner, guest, outsider, suite, run, runs, png, writeStepScreenshot };
}
