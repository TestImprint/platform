# Device setup wizard

Open **Device Lab → Setup wizard** before connecting a new phone or simulator. The wizard separates configuration, read-only host diagnostics, discovered inventory, and actual Appium session verification.

![iPhone setup wizard with numbered callouts](/docs/images/device-setup.png "Example workspace with an offline runner and an offline demo iPhone. No diagnostics or device session have run; a real connected device and configured host are required.")

1. Choose **iPhone / iOS simulator** or the platform you intend to test.
2. Select the private runner attached to your device. Its displayed status matters: the offline example cannot report new checks until its connector is online.
3. Use **App builds** to register a compatible application when testing a native app.
4. Read **Connector diagnosis** after requesting real setup checks. An empty report is not a successful setup result.
5. Verify availability before opening **Live Studio**. The offline example remains unavailable and its session action is disabled. An iPhone browser profile is separate emulation and does not connect a physical phone.

## Private Android and iOS

Create/enroll a private location first. Its connector should run on the machine attached to the device or hosting its emulator/simulator. Set `TESTIMPRINT_MOBILE_ENABLED=1` to opt into device inventory and jobs. Appium native execution also needs its matching platform driver and an Appium provider at the same location. `TESTIMPRINT_APPIUM_URL` configures the connector's Appium endpoint.

Select the private runner and optional Appium provider, then choose **Run real setup checks**. The request is queued for that connector; the dashboard server does not run local machine commands or probe arbitrary private Appium URLs. The connector reports:

- its actual mobile opt-in state;
- ADB availability and authorized/unauthorized Android devices;
- full Xcode selection/tool availability on macOS;
- physical iOS pairing, Developer Mode and connection status reported by `devicectl`;
- installed Appium CLI and XCUITest/UiAutomator2 drivers;
- the selected Appium server's real `/status` response;
- available/booted inventory from normal device discovery.

Results show **passed**, **failed**, **warning**, or **not checked** with remediation. An installed SDK is not treated as proof of a working device session. Read-only diagnostics do not install software, change trust settings, sign WebDriverAgent, or create Appium sessions.

For a physical iPhone, connect and unlock it, trust the Mac, enable Developer Mode, and confirm it in Xcode's Devices and Simulators window. WebDriverAgent signing/provisioning and developer-certificate trust must be configured for that phone. A missing/unavailable device remains unavailable. The wizard explicitly reports **WebDriverAgent session: not checked** until you open an actual Studio session; Appium session errors provide the evidence when signing, installation or trust fails.

A mobile-disabled connector still polls setup requests, so it can report why mobile work is unavailable. An offline connector cannot complete checks. Requests show pending state; retry after restoring the connector or after two minutes if it restarted during diagnostics.

## Cloud devices and app builds

Cloud targets use existing BrowserStack/Sauce provider configuration and **Verify**. Provider authentication/catalog access does not reserve a specific phone or guarantee capacity. Actual provider/device capacity is checked when opening Studio or starting an automated run.

Native Android uses APK builds. A physical/cloud iOS device needs an IPA; an iOS simulator needs a simulator `.app.zip`. Local devices can use an already installed package/bundle identifier. Uploads and provider references must match the target platform. Registering a local device starts it offline; a real connector inventory heartbeat establishes availability.

Use **Open Live Studio** from a ready Appium device to perform the final session test, inspect its actual screen, and record a flow. See [Live Device Studio](device-studio.md) and [Device Lab](device-lab.md) for execution and recovery.
