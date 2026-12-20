# TestImprint user guide

TestImprint brings automated tests, manual checks, release coverage, and the evidence behind each result into one workspace. Start with one useful test against your application, then add the browsers, devices, data, and release checks your team needs.

For a short first-test walkthrough, follow [Getting started](/docs/getting-started). If something is not working, use [Troubleshooting](/docs/troubleshooting).

## Find your way around

The workspace selector at the top of the sidebar determines which team's records you see. Check it before creating a test or looking for a missing run. On a phone, open the sidebar with the menu button. Workspace search and **⌘/Ctrl K** help you find records, documentation, and navigation commands. **Documentation** opens the searchable guide library.

| Area | Use it for |
| --- | --- |
| **Dashboard** | Check the pass rate, open recent runs, review your work queue, or follow the first test guide |
| **Tests** | Edit, run, or export browser, API, and native flows |
| **Test library** | Open the Cloud Recorder, test cases, suites, requirements, or test data |
| **Runs** | Inspect an execution, its release gate, steps, screenshots, and captured state |
| **Failures** | Open the failure inbox to assign, investigate, and verify recurring failures |
| **Releases** | Freeze release scope and collect manual and automated acceptance evidence |
| **Review & triage** | Review visual changes, selector healing suggestions, and quality policies |
| **Execution targets** | Manage emulation profiles, devices and app builds, private locations, and BrowserStack |
| **Operations** | Open schedules, Testing Lab, Platform Workbench, and Settings |

Some actions require an editor or administrative role. External tools may also need configuration before they can execute.

## Review your dashboard

In the **Full** workspace view, choose the last 7, 30, or 90 days under **Run activity**. The chart groups results by UTC day, or by week for 90 days. The pass rate counts passes out of all runs that passed, failed, or ended in error. Choose **Failed** to see the matching runs for that period, or open a run under **Recent runs** to inspect its evidence.

The date range leaves **Your work queue** unchanged. It shows failures assigned to you, active runs, visual reviews, and release blockers. Choose **Refresh dashboard** to check for updates. In **Compact** view, the queue focuses on assigned failures and active runs.

Expand **First test guide** to see your next step if the guide has collapsed.

## Record your first browser test

Choose a short journey with a visible outcome, such as entering a search term and checking that results appear. Use a test environment and dedicated test account so repeated execution has predictable effects.

1. Choose **Record a test** on the dashboard. Enter your application's HTTP or HTTPS URL or select **Sample checkout**, then choose **Start recording**.
2. Complete the journey in the browser displayed inside TestImprint. This is a separate browser session from your dashboard browser.
3. Choose **Stop recording**, review **Recorded steps**, name the flow, and choose **Save Flow**.
4. Open the saved flow in **Tests**. Choose **Edit** and add an **assert** action that checks expected text, a visible element, an input value, or an element count. Save the changes.
5. Choose **Run flow**. Select an environment or ad-hoc URL and a target type. Expand **Browser & runner** if you need to change the defaults, then check **Run selection** and choose **Start run**.

Recordings capture actions; assertions make them tests. A sequence of successful clicks alone does not establish that the application produced the expected outcome. The dashboard guide tracks recording a real flow, adding an assertion, and obtaining a verified pass. Demo examples help you explore but do not complete those milestones.

For sign-in, store secret variables in **Settings → Environments** and reference them in steps, for example `{{TEST_EMAIL}}` and `{{TEST_PASSWORD}}`. If the recorder produced `{{PASSWORD}}`, provide that variable or change the reference to your environment's name. Keep credentials out of flow names, URLs, comments, and ordinary dataset fields.

Recordings can retain tab and iframe context. Review these contexts when editing payment, sign-in, or other embedded journeys. See [Flows](/docs/flows), [Tabs, popups & frames](/docs/browser-contexts), and [Environments](/docs/environments).

## Create your first API test

1. Open **Tests → New API test** and give it a name.
2. Choose the HTTP method and replace the example URL with your test endpoint.
3. Set the expected status and JSON assertions. Add headers or a body when needed, using secret references for authentication.
4. Choose **Create API test**, review the saved request, and select **Run flow**.
5. Inspect the API step's response evidence and assertions in the result.

The request builder also accepts supported collection imports. Review every imported request before running it, especially its target, authentication, and operations that change application data. A flow can combine API setup, browser interaction, and API verification. Browser cookies do not automatically authenticate API steps. See [API testing](/docs/api-testing).

## Understand a run result

Open **Runs**, or follow a run from its flow, suite, or test plan. Start with the **Release gate** and its explanation, then inspect the first failed step and its evidence.

The execution status describes what happened during the attempt. The release gate evaluates the complete quality result, including required checks and retries. Actions can finish while visual approval is pending, or succeed while a required accessibility or performance check fails. Use the gate when deciding whether the test satisfies a release requirement.

Each run retains the definition and settings captured when it was queued. Editing the live flow does not rewrite the run. If the gate links to a final retry, inspect that evidence. **Re-run** creates a new execution; an external imported result instead needs a fresh report from its original framework.

### Inspect captured state

In **Snapshot Explorer**, choose a step and its **Before** or **After** state. Search the element tree or select an element in the preview. Use **Fit width** for an overview, **Actual size** for detail, and **Expand preview** for more space. At actual size, scroll inside the canvas. Press Escape to leave expanded inspection.

Compare with the before state or a compatible passing run to inspect structural changes. The preview is a passive reconstruction: it does not run application scripts or repeat actions. Screenshots provide actual pixel evidence. Missing or expired captures remain unavailable; older runs may never have collected them.

The **Failure timeline** connects steps with observed navigation, requests, console errors, API actions, and supported device events. Filter by event type or step. An observed difference helps investigation but does not prove its cause.

Use **Review assertion** when a captured element suggests a useful check. Review values before adding it to the flow. If the source changed, TestImprint requires a fresh review instead of overwriting it. See [Runs & healing](/docs/runs), [Snapshot Explorer](/docs/snapshot-explorer), and [Versions & frozen runs](/docs/version-history).

## Repeat tests with suites and schedules

Create a suite in **Suites** and add related flows. In its execution profile, select the browsers or targets, environments, profiles, and dataset rows you need. Save the profile before relying on it for future launches or schedules.

A matrix creates separate executions for selected combinations. One passing combination does not hide another that failed. A small smoke suite provides frequent feedback; a broader suite can support release validation. **Schedules** shows recurring execution. Its environment and execution location must remain available.

BrowserStack desktop targets replace the local browser dimension. A Device Lab matrix selects actual device targets and is separate from browser emulation. See [Suites & schedules](/docs/suites).

## Connect cases, requirements, and releases

A flow says how automation executes. A test case describes what to verify and can link to a flow. Use **Test Cases** for preconditions, manual instructions, expected outcomes, priority, and organization.

For an acceptance cycle:

1. Create a release in **Releases** and add a test plan.
2. In the plan, choose **Select test cases**, then **Freeze selected cases** to retain the reviewed definitions for this cycle.
3. Assign cases to workspace members. Follow each case in the **Execution queue**, recording step outcomes, observations, notes, and evidence links.
4. If the plan has an automation suite, launch it from the plan to collect its current automated batch.
5. In **Requirements**, create acceptance requirements and choose **Link reviewed test cases**. Follow their plan and run evidence.
6. Resolve remaining readiness reasons before an authorized reviewer completes the plan or approves the release.

Manual outcomes distinguish passed, failed, blocked, skipped, retest, and untested. A manual pass requires the frozen steps to pass. Skipped cases do not satisfy readiness. A case or requirement link can become **stale** when its source changes. Explicitly review the latest definition and collect appropriate evidence again; an older pass does not automatically verify changed behavior. A manual result cannot override a failing automated gate.

See [Test cases](/docs/test-cases), [Requirements coverage](/docs/requirements), and [Releases & test plans](/docs/releases).

## Give tests suitable data and sign-in

Use **Settings → Environments** for a target URL and reusable variables. Use suite datasets for static input rows. Open **Test Data & Impact** when runs need fresh records, exclusive accounts, or reusable browser authentication.

Select resources under **Managed test data & authentication** in the flow or suite execution form. Factories can create per-run values and application resources; account pools prevent simultaneous use of the same account. Browser sessions must match their allowed origins and can expire like other logins.

Review the cleanup ledger when resources remain unavailable. An account awaiting reset is deliberately held until cleanup is confirmed. Ask an administrator to investigate uncertain cleanup before retrying it. See [Managed test data](/docs/managed-test-data) and [Change-aware PR testing](/docs/change-aware-selection).

## Test phones, native apps, and cloud browsers

| Goal | Start here | Evidence |
| --- | --- | --- |
| Check an iPhone-sized responsive layout | **Device Profiles**, then a flow or suite | An emulated browser context |
| Try a site yourself in iPhone Safari | Open its reachable URL in Safari | Your manual observations on that phone |
| Follow a guided manual case on a phone | **Testing Lab → Team & field testing → Phone companion** | A manual result and submitted evidence |
| Automate hardware, an emulator/simulator, or a native app | **Device Lab → Setup wizard**, then execution or **Live Studio** | An actual allocated driver/device session |
| Test desktop browser/OS combinations on BrowserStack | **Platform Workbench → BrowserStack & cloud** | A configured remote browser session |

An iPhone profile and a WebKit run do not establish that a physical iPhone was tested. For manual Safari access or a companion link, use a deployment or LAN URL reachable from the phone. `localhost` on the phone means the phone itself. An administrator may need to make a development server reachable; entering a URL does not create a tunnel.

For native iOS automation, follow the setup wizard's actual checks. Physical phones require appropriate Mac/Xcode, pairing, Developer Mode, Appium, and WebDriverAgent setup. App builds must match the selected platform and device type. Availability comes from a real connector or configured cloud provider.

**Live Studio** opens an exclusive session. Inspect its screen and hierarchy, select elements, perform supported actions, and save the recorded steps as a flow. Close the session when finished. A device needing cleanup must be inspected before reuse.

Desktop BrowserStack accounts are configured in the Workbench; BrowserStack mobile providers are in Device Lab. Verification checks access and configuration, not guaranteed capacity for the next run. Private applications may need an explicitly configured BrowserStack Local connection.

See [Device profiles](/docs/devices), [Device Lab](/docs/device-lab), [Setup wizard](/docs/device-setup), [Live Studio](/docs/device-studio), [Phone companion](/docs/team-lab), and [BrowserStack](/docs/browser-cloud).

## Import reports or export automation

Open **Settings → Reporters** for framework setup, import history, and exports. Existing Playwright, Java JUnit, Pest, PHPUnit, and other compatible results can arrive through the configured reporter, CLI, or API. They describe external executions and do not become replayable recordings. Skipped results remain distinct from passing tests. Use a new report identity for a genuinely new execution.

From a flow, choose **Export automation** to review a generated project for Playwright TypeScript, Java/JUnit, Pest browser, Pest/Laravel HTTP API, or Appium TypeScript. Review its capability report before downloading. Unsupported actions block generation; action-only mode explains omitted platform checks. Supply runtime variables in your own environment, execute the project there, and upload its report to connect the result to the frozen export.

For release evidence, an authorized administrator can seal an eligible release in **Testing Lab → Team & field testing → Evidence packs** and download its HTML or PDF snapshot. A pack does not extend separate artifact retention.

See [Imports](/docs/imports), [JUnit/Pest/PHPUnit reporting](/docs/junit-reporting), [Automation generation](/docs/automation-codegen), and [Evidence packs](/docs/team-lab).

## Use the labs for deeper testing

![Platform Workbench health console with workflow tabs, healthy demo checks, database status and scoped recovery controls](/docs/images/platform-health.png "Demo workspace captured 2026-11-18. 1 choose a workspace tool; 2 review overall health; 3 inspect database readiness; 4 reconcile expired claims when needed. Optional adapters are shown as configured or unavailable; no recovery action was invoked for this image.")


**Testing Lab** connects **Author & execute**, **Investigate**, **Services & environments**, and **Team & field testing**. Use it for conditional journeys, files and network scenarios, live debugging, snapshot comparison, controlled repeats, service inboxes, previews, contracts, components, load tests, discussions, reviews, and exploratory sessions.

**Platform Workbench** has five areas:

- **Health & recovery** explains platform, worker, delivery, and target state.
- **Database & realtime** checks configured application data and streaming interactions.
- **Deep quality** provides configured fuzzing, mutation, source coverage, pairwise, localization, upgrade, and security workflows.
- **Git & operations** contains configured definition synchronization and operational controls.
- **BrowserStack & cloud** manages remote desktop execution and session evidence.

External engines, databases, adapters, and paid providers require configuration and access to an appropriate test system. A saved configuration is not proof that another application was tested successfully. See [Testing Lab](/docs/testing-lab) and [Platform Workbench](/docs/platform-workbench).

## Work with your team

Use **Settings → Team** to invite teammates and review access. Workspace roles determine available actions.

| Role | Typical work |
| --- | --- |
| **Viewer** | Read workspace records, results, and retained evidence |
| **Editor** | Author tests, launch journeys, review results, and contribute to investigations |
| **Admin** | Manage integration and quality configuration, plus authorized administrative reviews |
| **Owner** | Workspace administration, including members, invitations, and API-key management |

Some actions have additional rules. Publishing a reviewed test branch requires an independent authorized reviewer. API keys have workspace scopes and retain their creator's current workspace permissions. Companion links grant only their assigned manual session and should stay private.

Open **Failures** to see open and acknowledged failures together. Search for a failure or test, select a result, and choose **Triage failure** to assign an owner and record investigation notes. Use **Linked defects** to create a defect through a configured integration. Compare the affected run with the last passing run and rerun the test for verification. **Resolve with evidence** requires a passing run for each affected context. Review selector healing suggestions against intended behavior before approval.

Discussions in **Testing Lab → Team & field testing** keep decisions beside evidence. Mentions are recorded inside TestImprint and do not automatically send email or chat messages. Configure notifications separately in **Settings → Integrations**.

See [Workspaces & teams](/docs/workspaces), [Failure triage](/docs/workflows), [Defect tracking](/docs/defects), [Integrations](/docs/integrations), and [Team workflows](/docs/team-lab).
