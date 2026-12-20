# Passkeys and biometric scenarios

Virtual WebAuthn actions create a Chromium DevTools authenticator for the current browser journey. They support CTAP2/U2F, internal/USB/NFC/BLE transport, resident-key and user-verification settings, automatic presence, credential-count assertions, credential-ID capture, credential import from a runtime JSON variable, clearing and removal. Authenticators are removed and their DevTools session detached during cleanup.

Add a **WebAuthn / passkey** step before your application's registration or sign-in action. Create a named authenticator, interact with the application normally, and assert the expected credential count. Captures stay in transient runtime variables. Importing a credential requires a runtime variable; private keys and credential IDs are added to redaction values and never included in public step metadata. A valid secure WebAuthn origin is still required: use HTTPS or localhost with the correct relying-party ID.

This controls a virtual browser authenticator, not a physical security key. Firefox, WebKit and mobile targets fail explicitly. Authenticator behavior may vary on hosted Chromium providers; BrowserStack account execution requires your credentials and has not been verified by local mock tests. Generated projects currently report WebAuthn as unsupported rather than silently dropping it.

## Native biometric prompts

The native step editor supports **Enroll biometric**, **Assert biometric enrollment**, and **Send biometric match**. Local iOS simulators use XCUITest's `isBiometricEnrolled`, `enrollBiometric` and `sendBiometricMatch` execute methods. Face ID and Touch ID matching support pass/fail; the prior enrollment state is captured, restored and verified when the driver session closes. Cleanup failure quarantines the device rather than declaring it reusable.

BrowserStack native matching uses its biometric executor with pass, fail or cancel. Enable biometric instrumentation on the Device Lab provider and upload a compatible instrumented application; your BrowserStack plan and app must support that feature. The adapter does not claim that entering settings enabled the application successfully. Managed cloud enrollment/readback is unsupported and fails explicitly. Local physical-device biometric overrides and Android emulator biometric simulation are also unsupported.

`test/browser-context.mjs` performs real local Chromium virtual-passkey registration. `test/browser-biometrics.mjs` checks Appium protocol commands, restoration and failure cleanup against a W3C fixture. Neither test claims physical-device or live BrowserStack validation.
