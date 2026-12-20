# Device Lab

Device Lab executes mobile web and native app flows on registered hardware, Android emulators, iOS simulators, BrowserStack, and Sauce Labs. Browser viewport profiles remain available separately under Devices; they emulate browser layout and do not provide a native device session.

## Execution support

| Target | Driver | Web | Native | Execution host |
| --- | --- | --- | --- | --- |
| Android physical/emulator | Playwright Android | Chrome | No | Private connector with ADB |
| Android physical/emulator | Appium | Chrome | APK/preinstalled package | Private connector with UiAutomator2 |
| iOS physical/simulator | Appium | Safari | IPA (physical), simulator ZIP, preinstalled bundle | macOS private connector with XCUITest |
| BrowserStack/Sauce Labs | Appium | Provider supported mobile browser | Local upload or provider app reference | Cloud worker |

Appium targets cannot provide Playwright network mocks, WCAG/axe scans, or page performance measurements/budgets. Runs that require those capabilities fail closed rather than reporting an unsupported check as passed. Use Playwright Android mobile web when those browser checks are required.

Playwright Android launches the device's existing Chrome profile, so browser storage and sign-in state can persist between runs. Prepare or clear that profile on the connector host when a test requires a fresh session. Appium session options (`orientation`, `noReset`, `autoGrantPermissions`, and `autoAcceptAlerts`) require the Appium driver; Playwright Android rejects these options instead of silently ignoring them.

Boot emulators and simulators and authorize connected hardware before discovery. The connector reports available, booted devices; a manual local registration starts offline and cannot assert availability. Cloud targets become ready when their configured provider has been verified. Appium and platform drivers must already be installed and running on the connector host. iOS testing requires the appropriate Xcode signing and device provisioning. Cloud target labels represent configured device requests; actual provider capacity is determined when the session starts.

## Setup

An owner or administrator configures providers, devices, and builds in **Device Lab**. Editors can run flows and reserve devices. Viewers can inspect inventory and evidence. API keys additionally need `admin` for setup, `run` for reservations and dispatch, and `read` for reads.

1. Create a private location and enroll its connector using the existing location instructions. Set `TESTIMPRINT_MOBILE_ENABLED=1` on that connector to opt into mobile inventory and jobs. Browser-only connectors do not claim mobile jobs.
2. For Playwright Android, connect an authorized ADB device/emulator. For native or iOS work, add an Appium provider at that same private location, using its connector-reachable HTTP(S) endpoint. Endpoints cannot contain credentials or query parameters. Configure optional credentials in the dedicated fields. The central server does not probe private Appium endpoints.
3. For BrowserStack or Sauce Labs, save the dedicated username/access key and run **Verify**. Verification makes a read-only request to the provider catalog using an allowlisted HTTPS endpoint. Select the Sauce region if applicable. Saving changed credentials/configuration disables the provider until verification succeeds again.
4. Register a cloud target, or let connector inventory discover local devices. Record the actual platform version and supported browser/native capabilities. A local Appium device must use a provider at the same private location.
5. Upload an APK, IPA, or simulator ZIP up to 200MB. Local uploads are stored beneath `MOBILE_APP_DIR` (default `var/mobile-apps`) with a SHA-256 checksum. JSON registration can instead use a `bs://...` BrowserStack reference, `storage:...` Sauce reference, or a preinstalled Android package/iOS bundle identifier for a private device. Cloud runs require an upload or provider reference. A build referenced by run history cannot be deleted.
6. Select the device and web/native mode when dispatching a flow or suite matrix. Schedules inherit the saved suite matrix; native matrices and profiles with saved environments can omit an ad-hoc URL. Use `active:false` when creating a schedule that must not execute. Native mode requires a registered build; iOS simulator ZIPs and physical/cloud IPAs are validated separately. Provider options, device identity, app checksum, and device cohort are frozen into each run. Credentials stay encrypted on the server and are resolved only for the authorized worker.

A local build dispatched to a cloud provider is uploaded only as part of the explicitly requested run. It is not uploaded during registration, provider verification, or inventory discovery.

## Leases and recovery

The database is the source of device ownership. Acquiring a run or manual reservation uses an atomic conditional update and a session journal in the same transaction. A device has one owner across cloud workers, private connectors, and reservations. Busy devices can receive queued work but cannot be leased concurrently. Manual reservations last 1–60 minutes and can be released by their owner or an administrator.

Run leases last 60 seconds and workers renew them every 15 seconds. Evidence, app downloads, heartbeat, and completion require the current unexpired run/device/session token. Stale tokens cannot overwrite results or release a replacement owner's device. Private inventories become stale after two minutes; cloud targets do not require private inventory heartbeats.

After a run lease expires, recovery finalizes that run as an execution error and disables the device. Device actions are never replayed automatically. An administrator must stop or inspect any abandoned Appium/provider session, confirm cleanup, re-enable the registration, and refresh inventory (or re-verify the cloud provider). A rescan alone does not re-enable a disabled device. Manual reservation expiry releases ownership without disabling otherwise healthy hardware.

Do not edit or remove a leased device/provider. Queued runs retain their frozen target; changing the device identity after queuing invalidates that work rather than redirecting it to different hardware.

## Connector API

All endpoints below require the private connector bearer token and are restricted to that connector's workspace/location:

- `POST /api/connectors/mobile/inventory` accepts `{devices:[{udid,name,platform,platformVersion,kind,driver,capabilities:{web,native,browsers}}]}`. Omitted hardware becomes offline. Inventory cannot move a registered UDID between locations or change an in-use identity.
- `POST /api/connectors/mobile/heartbeat` accepts `{runId,claimToken}`.
- `POST /api/connectors/mobile/jobs/:runId/evidence` accepts `{claimToken,stepIndex?,stepId?,category,mimeType,fileName,data,encoding,redacted?}`. Categories are `screenshot`, `video`, `device-log`, and `page-source`; each artifact is limited to 8MB and uploaded mobile evidence is limited to 40MB cumulatively per run. The shared limit counts screenshot/video/device-log/page-source bytes across all ownership generations, excluding server-generated visual diffs; concurrent uploads consume the budget atomically. Rejected uploads leave no artifact record or stored bytes. Binary data uses base64. Step references must match the frozen execution plan. Logs and source require connector-side redaction (`redacted:true`), followed by server-side masking of frozen environment secrets. Screenshots can contain application data; use test accounts and avoid capturing sensitive fields.
- `GET /api/connectors/mobile/jobs/:runId/app` downloads only the selected local build with `X-Mobile-Claim-Token` plus connector bearer authentication, and returns `X-Content-SHA256`. Never forward connector authorization to external URLs. The legacy `claimToken` query parameter is accepted, but headers avoid placing a lease token in URLs.
- Existing job claim/completion endpoints carry the mobile target and claim token. Mobile claims are opt-in. Cleanup failures disable a device rather than making it reusable.

Evidence uses the configured artifact store and authenticated run artifact downloads. Lease tokens and provider credentials are omitted from public Device Lab responses. App binaries use local private storage, not a public URL or the screenshot store. Persist and back up `MOBILE_APP_DIR` alongside the database and normal artifact storage; a database-only restore cannot restore app bytes. Retain `ENVIRONMENT_SECRET_KEY` so encrypted provider credentials remain readable.

## Verification

`node --import tsx test/device-lab.mjs` migrates an isolated temporary SQLite database and removes it afterward. It covers authenticated setup, workspace/role boundaries, concurrent run/reservation claims, stale token rejection, lost-lease recovery, scoped inventory, app integrity, evidence redaction, and mocked provider catalog verification. It makes no live provider calls and does not modify the user's database.
