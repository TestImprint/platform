# Live Device Studio

Open **Device Lab → Live Studio** to inspect and record an actual Appium device session. Studio supports private Android/iOS hardware, emulators/simulators, and verified cloud providers. Automated Device Lab execution remains available separately. Playwright Android devices do not provide an Appium Studio session.

## Start and inspect

1. Finish **Device Lab → Setup wizard**. A local device needs a fresh connector inventory, an enabled Appium provider at that location, and an available device. Release any manual reservation first.
2. Select a device and **Native / hybrid app** or **Mobile web**. Native mode needs a matching uploaded build, provider reference, or locally installed app package/bundle. Mobile web can optionally start at an HTTP(S) URL. On a physical phone, `localhost` refers to the phone; use a reachable staging/LAN URL.
3. Choose a session limit of 1–60 minutes and select **Open Studio session**. This creates a real Appium session. Cloud sessions can incur charges from your configured provider. A successful tool check or saved registration is not a substitute for actual session creation.
4. Click the current screen or a row in the accessibility hierarchy to inspect an element. Screen clicks select elements; they do not tap the device. Studio prefers resource IDs or accessibility IDs and can fall back to the hierarchy's XPath. Review generated selectors before using them in a durable test.
5. Use explicit action controls to tap, type, clear, swipe, navigate app lifecycle, handle alerts, rotate, or add visibility/text assertions. Actions go through a serialized, durable command queue. The displayed capture time identifies the latest confirmed screen, not a predicted device state.

The default live refresh requests a screenshot and accessibility hierarchy every three seconds while the owner/admin controls an active session. Disable **Live refresh** for deliberate inspection and use **Refresh screen** when needed. An offline/disconnected connector shows pending/error state; Studio never substitutes a simulated device screen.

## Record a flow

Enable **Record successful actions** before interacting. Only device-confirmed actions become recorded steps; inspecting the hierarchy and refreshing the screen do not. Each recorded step keeps its execution timestamp. Remove an unwanted recorded step or clear the recording without repeating its device action.

Mark sensitive text as **Sensitive Studio input** and choose its recorded environment-variable name. The command is encrypted at rest; the saved flow contains `{{VARIABLE_NAME}}`, not the typed secret. Secure native fields are also detected by the driver. Automatic detection uses a generated `STUDIO_SECRET_N` variable if no name was supplied. Configure that variable in a saved environment before executing the resulting flow.

Studio hides screenshots when a secure field may be visible or the session has interacted with secret text/captures. Source values and known secrets are redacted. A hidden screen can still be inspected through the redacted accessibility hierarchy. Start a new session after clearing sensitive application state when fresh screen capture is needed.

Enter a flow name and choose **Save recorded flow**. The full flow editor opens for review, reordering, additional API/native steps, and assertions. Repeating a save for an unchanged recording returns the same flow. Changing the recording and saving creates a new flow instead of silently replacing an earlier saved definition. Network/permission conditions and native quality checks can be authored in that full editor for automated execution; Studio's interactive controls are intentionally limited to inspection and recording commands.

## Close and recover

Use **Close device session** to delete the Appium session and release the device. The recording remains available in recent Studio sessions; the live screen/source is discarded. Studio restores the orientation captured at session creation before closing.

Browser controllers send a heartbeat every ten seconds. After about 45 seconds without the controller, reconciliation requests an explicit driver stop. A connector/worker must confirm cleanup before the device becomes reusable. Lost leases or unconfirmed session creation/deletion quarantine the device; commands with uncertain results are never replayed automatically. An administrator must inspect and close abandoned Appium/provider sessions, re-enable the device, and refresh inventory or verify the provider.

Leaving the Studio view stops its controller heartbeat. Saving a flow opens the flow editor, so close the device session first when you have finished recording. A read-only viewer does not keep another user's device session alive.

## Permissions and API

Workspace editors can open and operate their own sessions. Owners/admins can also operate another member's session. Viewers can inspect sanitized state and recordings, but cannot create sessions or send commands. Diagnostic configuration requires an owner/admin.

- `GET /api/device-lab/studio/sessions` lists recent sessions without screen blobs or command/driver tokens.
- `POST /api/device-lab/studio/sessions` accepts `{deviceId,mode,appBuildId?,targetUrl?,minutes?,requestId,options?}`. Use a stable unique `requestId` when retrying session creation.
- `GET /api/device-lab/studio/sessions/:id` returns the latest sanitized screen/hierarchy and recording.
- `POST /api/device-lab/studio/sessions/:id/heartbeat` maintains the controller connection.
- `POST /api/device-lab/studio/sessions/:id/commands` accepts `{type:'snapshot'|'action'|'stop',requestId,action?}`. A mobile action is `{type:'mobile',mobile:{command,...},record?,variableName?}`. A web navigation action is `{type:'navigate',url,record?}`.
- `POST /api/device-lab/studio/sessions/:id/save` accepts `{name}` and returns its saved flow.
- `DELETE /api/device-lab/studio/sessions/:id/recording` clears recorded actions; append `/:stepId` to remove one step. Wait for outstanding commands before editing a recording.

Private connectors opt into mobile control with `TESTIMPRINT_MOBILE_ENABLED=1`. They poll `/api/connectors/studio/claim`, renew `/heartbeat`, and report `/commands/:id/complete`. Session and command tokens fence every result, heartbeat, and app download to the enrolled location and current device lease. Session transport state and queued command payloads are encrypted; public device/session APIs omit them. Cloud Studio uses only the fixed endpoints selected by the existing BrowserStack/Sauce provider adapter.

`node --import tsx test/device-studio.mjs` checks this lifecycle with an isolated database and mocked W3C transport. `test/device-studio-ui.mjs`, run after a fresh build, exercises the browser, real API command queue, and mocked connector. Neither check controls real hardware or contacts a paid provider.
