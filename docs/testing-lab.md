# Testing Lab

Open **Testing Lab** in the dashboard. Four workspaces connect authoring, investigation, service testing, and team evidence. Run details link directly to **Investigate**; flow details link to **Debug journey**.

## What is included

| Capability | Where to use it |
|---|---|
| Live run debugger | Investigate → Live debugger |
| Synchronized snapshot comparison and first observed difference | Investigate → Snapshot workbench |
| Visual branches, loops and conditional waits | Author & execute → Visual journeys; open the flow editor |
| Upload fixtures and document download checks | Author & execute → File fixtures; advanced flow blocks |
| Email/SMS/webhook inboxes, extraction and TOTP | Services & environments → Messaging; advanced flow blocks |
| Synchronized isolated browser actors | Advanced flow block → Actors |
| Stateful network scenarios, HAR and request assertions | Author & execute → Network scenarios; flow composition |
| Disposable preview environments | Services & environments → Preview environments |
| Versioned contracts and compatibility verification | Services & environments → Contracts |
| Role/resource/tenant permission matrices | Author & execute → Permission matrix |
| Controlled flake experiments | Investigate → Flake experiments |
| Evidence threads and mentions | Team & field testing → Discussions |
| Draft branches, validation, independent review and publication | Team & field testing → Test reviews |
| Phone companion and guided manual evidence | Team & field testing → Phone companion |
| Application trace correlation | Investigate → Application traces |
| Isolated Storybook component interactions, accessibility and visual review | Services & environments → Components |
| Measured route, control, API and Chromium code coverage | Investigate → Coverage explorer |
| Bounded HTTP load, spike and soak profiles | Services & environments → Load testing |
| Exploratory charters and finding promotion | Team & field testing → Exploratory sessions |
| Immutable release HTML/PDF evidence packs | Team & field testing → Evidence packs |

See [Advanced journeys](runner-lab), [Service testing](testing-services), and [Team workflows](team-lab) for configuration and API details.

## Debug a fresh run

Choose a flow and a saved environment or target URL, select a browser, and mark breakpoints. **Start debug run** freezes the definition and environment and starts a new cloud run. The browser pauses before the first action. **Execute next step** advances execution, **Continue** follows remaining breakpoints, and **Pause at next step** requests a pause at the next boundary. **Test selector** reads matching element counts/tags without interacting with the application. The preview masks private inputs and tracked sensitive selectors.

Sequential advanced children expose checkpoints. Concurrent actor groups execute as a group so a debugger cannot deadlock their synchronization barriers. The debugger supports cloud browser/API flows; native device interaction uses Device Studio. Stopping or expiring a debug session ends execution without manufacturing a passing verdict. Pauses are limited to five minutes and sessions to thirty minutes. An interrupted debug worker cannot replay the same session under a new execution claim. Expired previews and probes are removed from API responses and cleared by the watchdog.

## Compare the whole journey

Choose a run in **Snapshot workbench**. TestImprint finds a retained canonical passing run with the same target, environment, browser and device cohort. It aligns after-state captures by stable step ID. Step selection updates both panes; scrolling is synchronized proportionally. Each pane retains zoom, actual-size and expanded inspection controls.

The first highlighted step is the earliest **observed structural difference**, not proof of causation. Missing, expired or incompatible captures remain explicitly unavailable. If an earlier capture is missing, the workbench cannot establish the first divergence. Passive DOM previews continue to disable captured scripts, forms, navigation and network requests. Screenshots remain the source of pixel evidence.

## Run controlled repeats

Select a cloud browser/API run with frozen inputs. Choose two to five repetitions, optionally with a second cohort adding up to two seconds of request delay. Each repeat uses the original definition, encrypted environment, browser and device configuration, with automatic retries disabled. Browser traffic, actor traffic and API actions receive the configured perturbation. Experimental roots do not inherit pull-request check IDs or test-plan execution links.

Reports preserve each run's canonical verdict and observed timings. Small samples do not prove a cause. Frozen inputs do not reset external application state; use managed data and dedicated accounts to isolate repetitions.

## Explore measured coverage

New cloud browser runs collect visited route paths, HTTP API endpoints, observed interactive controls, and request correlation headers. Select a route to inspect exercised and unexercised controls. Declare expected routes/endpoints to expose known blind spots. The platform cannot infer unseen application paths merely from a passing run.

Chromium additionally reports executed V8 functions and used CSS characters, without retaining application source code. These counts are not source-mapped line/branch coverage. Other browsers retain route/control/API observations and explicitly report unavailable code instrumentation. Main-context coverage does not include separate actor contexts; actor execution events, results and network assertions remain available. Capture budgets and retention can limit evidence.

## Correlate backend traces

Return a W3C `traceparent` response header from the application and import its spans through `POST /api/investigations/traces/import`. The authenticated adapter accepts a run ID and bounded spans with `traceId`, `spanId`, `service`, `operation`, `durationMs`, and `status` (`ok`, `error`, `unset`). Optional fields are `parentSpanId` and `startedAt`.

Correlation uses exact trace IDs and the step associated with the original request. Unmatched spans do not become guessed correlations. Request duration ends at response headers. Query strings, request bodies, authorization headers and arbitrary span attributes are omitted. Known environment/account secrets and credential patterns are masked in imported operation labels. Configure your application's observability adapter separately; the platform does not instrument another application automatically.

## Permissions and execution boundaries

Every authenticated read is scoped to the active workspace. Viewers can inspect saved evidence. Editors can author flows, launch investigations, import run traces, and contribute to team workflows. Service configuration, release export and independent test approval require the relevant administrative permissions. API-key scopes apply in addition to workspace roles.

Phone companion capabilities are signed, scoped, expiring and revocable. They expose their guided manual assignment rather than general workspace access. Local forwarding endpoints authenticate message deliveries separately. External email/SMS providers and preview deployment adapters require your configuration; paid services are not provisioned automatically.

## Verification

`npm run test:labs` exercises the isolated API and real Chromium workflows. Browser tests require `npx playwright install chromium` or a configured `PLAYWRIGHT_BROWSERS_PATH`. Individual suites cover runner logic/files/network/actors, service lifecycle and contracts, team/companion/evidence workflows, debugging and observed coverage. `npm run test:ui:testing-lab` verifies the workspace at desktop and phone widths after `npm run build`.

The migration adds versioned lab records, append-only events and structured advanced-step results. Existing definitions, releases and run evidence remain intact. SQLite deployment and worker recovery retain the platform's existing single-host scope.
