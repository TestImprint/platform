# @testimprint/sdk

This is the extended SDK workspace for the application. The examples below use the local workspace name and include APIs that are specific to this checkout.

## Install

```bash
npm ci
npm run build --workspace @testimprint/sdk
```

Run these commands from the application root. For other projects use Node.js 22 or later and [the public SDK](https://github.com/TestImprint/testimprint-javascript/tree/main/packages/sdk) with `npm install @testimprint-dev/sdk`. The unqualified `@testimprint` registry scope belongs to another publisher.

## Quickstart

```ts
import { TestImprintClient } from "@testimprint/sdk";

const client = new TestImprintClient({
  apiKey: process.env.TESTIMPRINT_API_KEY,
  // apiUrl is optional — defaults to TESTIMPRINT_API_URL or http://localhost:3001
});

const me = await client.auth.whoami();
console.log(`Signed in as ${me.user.email} in workspace ${me.workspace.name}`);

const flows = await client.flows.list();
```

## Authentication

Two modes, picked by which option you pass:

| Mode | Use when | Setup |
|---|---|---|
| **Bearer API key** | CLI, CI, server-to-server | `new TestImprintClient({ apiKey: "qvk_..." })` |
| **Cookie session** | Browser apps already logged in via the dashboard | `new TestImprintClient({ fetch: (u, i) => fetch(u, { ...i, credentials: "include" }) })` |

Use `client.auth.whoami()` to read `workspace.permissions` and `scopes`. API keys are restricted to the issuing workspace and the current permissions of their creator. Creating or switching workspaces and issuing or revoking API keys require a user session.

Workspace owners can set a member’s role and permissions with a session or an API key with admin scope. Use the membership ID from `listMembers`. A supplied override map replaces all previous overrides. Send `permissionOverrides: {}` to reset the member to role defaults.

```ts
await client.workspaces.updateMember(workspaceId, memberId, {
  role: "viewer",
  permissionOverrides: { "runs:execute": true },
});
```

Use an owner cookie session to manage pending links. Get the invitation ID from `client.workspaces.listInvitations(workspaceId)`. Call `getInvitationLink(workspaceId, invitationId)` to retrieve the current token or `regenerateInvitationLink(workspaceId, invitationId)` to invalidate it and start a new 14-day period. Share `/invite/<token>` privately with the invited person.

## Resource namespaces

```text
client.auth          .whoami() .listApiKeys() .createApiKey() .revokeApiKey()
client.flows         .list() .get() .create() .update() .delete() .dispatch()
client.runs          .list() .get() .analytics() .analyze() .waitFor() .listArtifacts()
                     .createShareLink() .listShareLinks() .revokeShareLink()
client.suites        .list() .get() .create() .update() .delete()
                     .addFlows() .removeFlow() .dispatch()
                     .listSchedules() .createSchedule() .updateSchedule() .deleteSchedule()
client.environments  .list() .create() .update() .delete() .findByName()
                     .listVariables() .createVariable() .updateVariable()
                     .deleteVariable() .revealVariable()
client.integrations  .list() .create() .update() .delete() .test() .listDeliveries() .events()
client.imports       .send() .junit()
client.reports       .listImports() .batches() .runJUnit() .suiteJUnit()
client.automation    .targets() .preview() .bundle()
client.workspaces    .list() .create() .rename() .switch()
                     .listMembers() .updateMember() .removeMember() .listInvitations() .invite()
                     .getInvitationLink() .regenerateInvitationLink() .revokeInvitation()
client.quality       .overview() .policy() .updatePolicy() .clusters() .compareRuns()
                     .visualReviews() .reviewVisual() .fragments() .createFragment()
                     .dataSets() .createDataSet() .auditEvents()
```

For endpoints not yet wrapped, `client.request<T>(method, path, opts)` exposes the raw fetch.

## Recipe 1 — Run a flow from CI and fail the build on failure

```ts
import { TestImprintClient } from "@testimprint/sdk";

const client = new TestImprintClient({ apiKey: process.env.TESTIMPRINT_API_KEY });
const env = await client.environments.findByName("staging");

const run = await client.flows.dispatch("flow_login_smoke", {
  environmentId: env.id,
  browser: "chromium",
});

const final = await client.runs.waitFor(run.id, {
  timeoutMs: 5 * 60_000,
  onUpdate: (r) => console.log(`  · ${r.status}`),
});

if (final.status !== "passed") {
  console.error(`Run ${final.id} ended ${final.status}`);
  process.exit(1);
}
```

## Recipe 2 — Import and export JUnit XML

```ts
import { TestImprintClient } from "@testimprint/sdk";
import { readFile, writeFile } from "node:fs/promises";

const client = new TestImprintClient({ apiKey: process.env.TESTIMPRINT_API_KEY });
await client.imports.junit(await readFile("build/pest.xml", "utf8"), {
  framework: "pest",
  reportId: "build-123-pest",
  suiteName: "Pest CI",
});
const batches = await client.reports.batches("SUITE_ID");
await writeFile("junit.xml", await client.reports.suiteJUnit("SUITE_ID", batches.items[0].id));
```

Use a new report ID for each execution and the same ID for upload retries. XML outcomes preserve errors/skips, suite properties, datasets, logs and known retry extensions. No actions are inferred from XML.

To download reviewed source, call `client.automation.preview(flowId, options)`, inspect its issues/files, then call `bundle` with its `generationId` and `expectedDefinitionHash`. ZIP output is a bounded `Uint8Array`; write it as bytes rather than decoding it as text.

## Recipe 3 — Verify and route a webhook

```ts
import express from "express";
import { parseWebhookEvent } from "@testimprint/sdk/webhooks";

const app = express();

app.post(
  "/testimprint-hooks",
  express.raw({ type: "application/json" }),
  (req, res) => {
    try {
      const event = parseWebhookEvent({
        rawBody: req.body,
        signature: req.header("x-testimprint-signature") || "",
        secret: process.env.TESTIMPRINT_WEBHOOK_SECRET!,
      });

      switch (event.event) {
        case "run.failed":
          // event.data is fully typed — failedStep, run, flow all narrowed
          await pageOnCall(event.data.run.id, event.data.failedStep?.errorMessage);
          break;
        case "heal.suggested":
          await postToReviewQueue(event.data.healId, event.data.confidence);
          break;
      }

      res.sendStatus(204);
    } catch (err) {
      res.sendStatus(401);
    }
  },
);
```

## Recipe 4 — Read environment variables into your script

```ts
import { TestImprintClient } from "@testimprint/sdk";

const client = new TestImprintClient({ apiKey: process.env.TESTIMPRINT_API_KEY });
const env = await client.environments.findByName("staging");
const vars = await client.environments.listVariables(env.id);

// Reveal the secrets we need (owner-only)
const email = await client.environments.revealVariable(
  env.id,
  vars.find((v) => v.key === "TEST_USER_EMAIL")!.id,
);
const password = await client.environments.revealVariable(
  env.id,
  vars.find((v) => v.key === "TEST_USER_PASSWORD")!.id,
);

await myPlaywrightTest({
  baseUrl: env.baseUrl,
  user: { email: email.value, password: password.value },
});
```

## Errors

All non-2xx responses throw [`TestImprintError`](./src/error.ts):

```ts
import { TestImprintClient, TestImprintError } from "@testimprint/sdk";

try {
  await client.flows.get("flow_doesnt_exist");
} catch (err) {
  if (err instanceof TestImprintError) {
    console.error(`HTTP ${err.status}: ${err.message}`);
    if (err.body) console.error("Server said:", err.body);
  } else {
    throw err; // network / unknown
  }
}
```

## Types

Every method is fully typed via the generated OpenAPI bindings. Curated aliases for common shapes:

```ts
import type {
  FlowSummary, FlowDetail, FlowStep,
  Run, RunDetail, RunDispatch,
  Suite, Schedule,
  Environment, EnvironmentVariable,
  Integration, ImportPayload,
  WorkspaceMember,
} from "@testimprint/sdk";
```

The full generated `paths` and `components` are also exported for advanced cases:

```ts
import type { paths, components } from "@testimprint/sdk";
```

## OpenAPI parity

This SDK regenerates its types from `docs/openapi.yaml` at every build, so it's never out-of-date with the API. If you spot a mismatch, the spec is the source of truth.

## License

MIT.

### Platform Workbench and operational engines

```ts
const health = await client.platform.health();
const hits = await client.platform.search("checkout");
const adapters = await client.platformOps.capabilities();
const deliveries = await client.platformOps.outbox();
const data = await client.dataStreams.overview();
const quality = await client.qualityLab.overview();
const browsers = await client.browserCloud.overview();
```

`platformOps` also wraps Git manifests/review drafts, dead-letter replay, fleet
planning, bounded key rotation, verified backups, regional journeys, maintenance,
and policy state. Administrative actions require an admin-scoped API key and an
owner/admin workspace role. External adapters must be explicitly configured.

`dataStreams` creates encrypted database connections and assertion/stream checks,
then starts, reads, or cancels leased jobs. `qualityLab` accepts discriminated
job inputs for fuzzing, mutation engines, localization, upgrade adapters and ZAP,
as well as imported coverage/mutation/security reports and pairwise matrices.
A completed record can still have a failed gate; inspect the returned evidence.

`browserCloud` configures and verifies BrowserStack providers and targets,
verifies/disconnects explicit Local instances, synchronizes run status, and
returns authenticated artifact bytes via `artifact(runId, kind)`. Artifact
responses are limited to 40 MiB; source credentials and signed provider URLs are
never returned. `qualityLab.pestMutationReporter()` returns bounded source text.
Appium native project exports use automation target `appium-ts`; imported reports
can identify framework `appium`.

## Scope results to a project

```ts
const { projects } = await client.projects.list();
const project = projects.find(item => item.name === "Checkout");
if (!project) throw new Error("Create the Checkout project first.");
const runs = await client.runs.list({ projectId: project.id });
await client.imports.junit(xml, { projectId: project.id, suiteName: "Smoke" });
```

Use `client.projects.create`, `update`, `move` and `delete` to manage membership. Deleting a project keeps the contained tests and their history. Project filters also apply to `client.flows.list` and `client.suites.list`.
