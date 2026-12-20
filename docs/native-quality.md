# Native quality and device conditions

Native flows can measure app readiness, enforce memory budgets, observe crashes/ANRs, and exercise device conditions. Add these commands in the native step editor. Each check records its source, timestamps, result, and any actual measurement or verified state under `mobileResult.nativeQuality`. Failed, unavailable, or unsupported required checks fail the step; they never produce invented measurements.

| Command | Supported execution | Evidence |
| --- | --- | --- |
| `measureStartup` | Appium Android/iOS native, including compatible cloud sessions | Time from app launch/activation to a visible readiness selector |
| `assertMemory` | Android UiAutomator2 exposing `memoryinfo` | Largest returned total PSS sample, converted from KiB to MiB |
| `assertNoCrashes` | Android Appium exposing timestamped logcat | Scoped crash and ANR events after a run-start baseline |
| `setNetwork` | Local Android Appium; Chrome page conditions with Playwright Android | Connectivity readback or acknowledged Chrome protocol conditions |
| `setPermission` | Android runtime permissions; selected iOS simulator privacy services; Chrome origin permissions | State read before and after the change |
| `backgroundApp` / `resumeApp` | Appium native Android/iOS | Verified foreground/background app state |

## Startup and memory budgets

For startup, choose a selector visible only when the app is ready, a cold or warm launch, and `maxDurationMs`. Cold mode terminates the app before launching it. The recorded `launchToVisibleMs` includes driver and network latency and excludes the termination call. It measures readiness observed by the automation, rather than an operating-system launch benchmark. Use the same driver/provider and readiness selector when comparing runs.

Memory checks require `maxMemoryMb` and an app package. The field is expressed in **MiB**. Missing, malformed, or zero process samples are unavailable evidence. iOS process-memory checks are unsupported through this adapter.

```json
{
  "command": "measureStartup",
  "startupMode": "cold",
  "appId": "com.example.app",
  "selector": { "using": "accessibility id", "value": "home-ready" },
  "maxDurationMs": 5000
}
```

## Crash and ANR observation

Place `assertNoCrashes` after the journey to inspect the observation window. The executor establishes a logcat baseline after driver initialization and before the first test action, ignores baseline entries, and scopes new crash/ANR records to the selected package. The check records the actual observation start time. An unrelated app's failure does not fail this check. This is an observation of available logcat evidence; it is not a guarantee that the app has no defects. Missing log types, timestamps, or capture support fail explicitly. iOS crash/ANR checks are unsupported.

## Network conditions

On local Appium Android, `offline` disables Wi-Fi and cellular data; `online` enables them. These settings do not control separate Ethernet or VPN transport. USB control is required for physical Android devices so a Wi-Fi ADB connection is not cut off. Slow profiles require an emulator, use its cellular presets, and disable Wi-Fi to avoid bypassing the cellular condition. `slow-3g`, `fast-3g`, and `lte` select `umts`, `hsdpa`, and `lte` respectively; they are driver presets, not measured throughput guarantees.

On Playwright Android, profiles affect the Chrome page, including explicit latency and throughput limits. They do not change the device's radios or the Node API-request engine. iOS and cloud Appium network conditions currently fail as unsupported instead of assuming provider-specific shaping APIs exist.

Connectivity returns to its captured original service state during session cleanup. Emulator speed returns to `full`. Chrome page conditions return to unthrottled. A failed restoration makes the run an error and requires device inspection before reuse.

## Permissions and lifecycle

Android permission names use full constants such as `android.permission.CAMERA`. Grant and deny use runtime permission changes with readback; resetting Android prompt flags is unsupported. iOS simulator services supported with state readback/restoration include microphone, photos, contacts, calendar, motion, reminders, and Siri. The Appium host may require `applesimutils`. Physical iOS permission changes use explicit system-alert interactions rather than programmatic privacy overrides. Chrome supports origin-scoped geolocation, notifications, camera, and microphone.

Original permission states are restored when the session closes, including after failures and cancellation. Unsupported or non-restorable states fail before mutation.

`backgroundApp.backgroundSeconds` accepts 0–300 seconds. Positive values return the app to the foreground after the delay. Zero leaves it backgrounded until `resumeApp`. Both commands verify the resulting app state.

## Evidence

Native execution captures before/after accessibility hierarchy snapshots and timestamped step, API, quality, and device events. Playwright Android captures normalized DOM snapshots and browser events. Sensitive fields and known secrets are redacted; raw session video is withheld after secret interactions. The run also retains a redacted `native-quality.json` diagnostic artifact. These are passive execution records and do not execute scripts from a tested app when viewed.

Driver behavior follows the official [UiAutomator2 execute methods](https://github.com/appium/appium-uiautomator2-driver/blob/master/docs/reference/execute-methods.md) and [XCUITest execute methods](https://github.com/appium/appium-xcuitest-driver/blob/master/docs/reference/execute-methods.md). A driver or provider can restrict an otherwise applicable command; the executor reports that restriction explicitly.
