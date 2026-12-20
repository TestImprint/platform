# Troubleshooting

Start with the symptom you can see. Keep the affected record link, the time of the problem, and the displayed error. Share these with your workspace administrator without copying passwords, API keys, cookies, or private companion links.

## I cannot sign in or find my workspace

- Open the TestImprint address provided by your team. Local, LAN, and staging addresses may have separate browser sessions.
- If your session expired, sign in again and reopen the record from the active workspace.
- Check the sidebar workspace selector. Records and API keys belong to a specific workspace.
- Accept invitations using the exact invited email. An expired, revoked, or already accepted invitation needs attention in **Settings → Team**.
- A **403** or disabled control usually means your role or API-key scope does not allow the action. A **401** usually needs valid authentication.

If the sign-in page loads but authentication consistently reports a network/server error, ask the administrator to check the deployment. Changing a password does not repair an unavailable API. See [Workspaces & teams](/docs/workspaces).

## The dashboard or recorder cannot connect

Open **Platform Workbench → Health & recovery** to inspect reported API, database, worker, and target state.

For Cloud Recorder, confirm the HTTP(S) application URL is reachable from the remote recording machine. Your browser reaching a private site does not establish that a cloud runner can reach it. If the dashboard works but the live screen never connects, the administrator may need to check WebSocket support in the network/proxy.

For applications available only on a private network, review **Locations** and select a suitable private runner for execution. BrowserStack may need a configured Local connection. See [Private locations](/docs/private-locations) and [BrowserStack](/docs/browser-cloud).

## My flow uses the wrong address or cannot sign in

1. Check the selected base URL in **Settings → Environments**.
2. Reopen **Run flow** and verify its environment or ad-hoc URL. An environment label alone does not change an address.
3. Review step references such as `{{TEST_PASSWORD}}`. Confirm matching variables exist in the selected environment and are secret where appropriate.
4. Check resources selected under **Managed test data & authentication**. Stored browser sign-in can expire and must match allowed origins.
5. Assert successful sign-in, so a login page is not mistaken for the expected application state.

Browser cookies do not automatically authenticate API steps. Configure API authentication explicitly. See [Environments](/docs/environments), [API testing](/docs/api-testing), and [Managed test data](/docs/managed-test-data).

## A run stays pending or waiting

Read its progress message. Work may be waiting for a worker, exclusive account, device, or private connector. Check **Locations**, **Device Lab**, and **Platform Workbench → Health & recovery** for the selected target.

For managed accounts, inspect the account and cleanup ledger in **Test Data & Impact**. Reset/cleanup pending deliberately keeps an account unavailable. Repeated launches do not confirm cleanup; ask an administrator to inspect it.

Interrupted work can end as an execution error. Unknown remote cleanup is not a pass. Start a new run after resolving the reported cause. Administrators have scoped recovery controls; see [Operations & recovery](/docs/operations).

## The steps passed, but the release gate did not

Read the **Release gate** reasons on the run. It includes required checks, retries, quarantine, and reviews. Visual review can keep the gate pending, while accessibility, performance, or missing execution evidence can prevent a pass.

Open **Quality Center** for the relevant review. Approve a visual change only after confirming it is intended. Use **View final retry evidence** when a retry supplies the final result. See [Runs & healing](/docs/runs) and [Failure triage](/docs/workflows).

## An element, popup, or iframe step fails

Inspect the failed screenshot and **Snapshot Explorer** before changing the selector. Confirm the application reached the intended state and the element belongs to the expected tab or frame.

In the flow editor, review **Execution tab and iframe path** or its **Browser context** action. A tab name must match the journey and a frame selector must identify the embedding frame. Review healing suggestions against the intended control.

Named context actions and virtual passkeys require a supported cloud browser target. Passkeys require Chromium and a valid WebAuthn origin. See [Tabs, popups & frames](/docs/browser-contexts) and [Passkeys](/docs/passkeys).

## A snapshot, comparison, or video is unavailable

- Older runs or private connectors may not have captured it.
- Artifacts may have expired or reached a capture/storage limit; inspect evidence notes.
- Passing comparisons need compatible retained evidence, including the browser/device context.
- Passive DOM previews disable scripts, requests, and navigation. External images/fonts may differ; inspect the actual screenshot for pixels.
- Video seeking needs timing metadata and a time inside the recording. Video may be withheld after sensitive interactions.

Use **Fit width**, **Actual size**, and **Expand preview** if a capture looks too small. At actual size, scroll inside the canvas. See [Snapshot Explorer](/docs/snapshot-explorer).

## My requirement or release plan is not ready

Read its readiness reasons. Look for unlinked requirements, untested/blocked/skipped cases, failing matrix rows, missing automation, pending reviews, or stale definitions.

For stale coverage, explicitly review the current source. **Review latest definition** accepts changed scope; it does not create fresh execution evidence. Check the plan's intended automated batch and every required combination. A manual pass cannot override a failed automated gate. See [Requirements](/docs/requirements) and [Releases & plans](/docs/releases).

## My iPhone cannot open the site or companion link

Use a deployment or LAN URL reachable from the phone. `localhost` on an iPhone means the phone, not your computer. Both devices need network access to a computer-hosted application, and an administrator must have enabled the required access.

In **Testing Lab → Team & field testing → Phone companion**, check **TestImprint URL reachable from phone** separately from the application-under-test URL. Expired, revoked, or completed sessions cannot accept more results. Request another session where appropriate, and keep its private link confidential.

An iPhone emulation profile does not connect physical hardware. For automated iOS execution, use **Device Lab → Setup wizard**. See [Phone companion](/docs/team-lab) and [Device setup](/docs/device-setup).

## A device is offline, busy, or needs cleanup

Use **Device Lab → Setup wizard** with the relevant location/provider. Read actual checks; configuration alone does not make hardware available.

For a physical iPhone, check connection, unlock/trust, and availability to the configured Mac. Developer Mode, Xcode pairing, Appium, and WebDriverAgent may need administrator setup. For Android, review authorization and driver checks. Match the app build to the platform/device type.

A busy device may belong to a run or reserved Studio session. Close your session when finished. If cleanup failed, inspect the device before an administrator re-enables it. See [Device Lab](/docs/device-lab) and [Live Studio](/docs/device-studio).

## BrowserStack verification or execution fails

Desktop accounts/targets are in **Platform Workbench → BrowserStack & cloud**; mobile providers are in **Device Lab**. Ask an administrator to check the correct account, target combination, app build, plan, and Local identifier.

Verification does not reserve capacity. Reverify an exact Local connection if stale. For interrupted runs, inspect unknown cleanup in the provider session; updating its result does not prove the remote browser stopped. Remote artifacts can be withheld after sensitive interactions. See [BrowserStack](/docs/browser-cloud).

## An imported report is missing, duplicated, or not replayable

Open **Settings → Reporters** and check import history, framework, workspace, and batch. Uploads need valid authentication and scope. Choose an explicit run/batch for exports.

Retrying the same report identity and payload returns its existing result. Changed content under that identity conflicts; new executions need new identities. Skipped tests remain skipped. Diagnostic report steps are not executable recordings, so rerun the original framework and upload fresh results.

If a generated project cannot be downloaded, read **Export automation**'s capability report. Choose a suitable target or adjust unsupported actions. Supply required runtime variables, execute the generated project, then upload a completed fresh report. See [Reporting](/docs/junit-reporting) and [Automation generation](/docs/automation-codegen).

## A save says the record changed

Reload the current version, review another person's changes, and reapply your intended edit. Draft publication, assertion insertion, and manual/release evidence use version checks to prevent silently replacing someone else's work.

For further help, provide the record link, active workspace, visible error, and attempted action. Keep credentials and private evidence out of public support messages.
