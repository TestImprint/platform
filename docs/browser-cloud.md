# BrowserStack desktop and mobile

Open **Execution targets → BrowserStack & cloud** to manage desktop accounts, browser/OS targets, Local Testing connections and session results. **Device Lab** manages BrowserStack real mobile devices and application builds.

## Connect a desktop account

![BrowserStack account setup with numbered callouts](/docs/images/browserstack-setup.png "Example workspace: the saved account is unverified and the credential fields are blank. No BrowserStack session was created; use your own account and access key.")

1. **Providers** is where an owner/admin connects and verifies desktop accounts. **Targets** and **Local Testing** configure the browser combinations and private-application connection afterward.
2. Check the account's status. **Unverified** means it has not passed the provider access checks; it does not indicate available browsers or capacity.
3. Enter a name, BrowserStack username, and access key under **Connect an account**, then choose **Save encrypted credentials**. These fields are empty in the example.
4. Choose **Verify BrowserStack** for the saved account. After successful verification, open **Targets** to save a browser/OS combination. Select it under **Browser & runner** in a flow's run dialog or **Browser & runner matrix** on a suite.

An administrator saves a BrowserStack username and access key. Credentials are encrypted and omitted from public APIs. Verification reads the official browser catalog and account plan; it creates no test session. Save a browser/OS target, then choose it in a flow run dialog or suite matrix. Cloud targets replace the local browser dimension; environment, device emulation and data dimensions still apply. They cannot be combined with a private runner or native-device matrix in one dispatch.

Dispatch freezes the encrypted account credentials, requested capabilities and a distinct cohort key. Changing a saved provider later does not change a queued run. The runtime connects to BrowserStack's Playwright endpoint using the installed Playwright client version. A session is listed only after an actual session ID is returned. Account limits and unsupported combinations can still cause allocation to fail; configuration does not imply available capacity.

## Private applications

Start the official BrowserStack Local binary on a machine that can reach the application:

```sh
./BrowserStackLocal --key "$BROWSERSTACK_ACCESS_KEY" \
  --local-identifier testimprint-staging --enable-logging-for-api
```

Verify that exact identifier in the Local Testing tab, then use the same identifier on the desktop target. Verification must be within five minutes of dispatch. The API projects only connection identity/status and never returns command-line arguments, private addresses or credentials. An administrator can disconnect a verified connection after its recorded sessions finish. TestImprint does not install or launch a Local process on your network.

For real mobile devices, configure Local and the identifier on the Device Lab BrowserStack provider. The connector/provider must be able to reach that connection. Application uploads and provider references retain the existing Device Lab validation rules.

## Outcomes, artifacts and recovery

Session outcomes use TestImprint's canonical quality verdict. Raw action success cannot mark a provider session passed while visual approval or another required gate is pending. Terminal runs are reconciled by the health tick, or with the authenticated sync endpoint. Requested remote video/log artifacts are proxied through authenticated, workspace-scoped routes with an allowlist and byte limits; provider keys are redacted from logs. Remote artifacts are withheld after sensitive interactions. Prefer TestImprint's redacted evidence for secrets.

A normal worker closes its Playwright/Appium session. If a worker disappears before confirming closure, cleanup remains **unknown**; the UI does not pretend a REST status update stopped the remote session. The configured desktop idle timeout is 90 seconds. Inspect/stop orphan sessions in BrowserStack if necessary. Expired remote claims fail closed instead of replaying a paid cloud journey automatically. Remote flake experiments are explicitly rejected until a provider concurrency/budget policy is configured.

The API supports account credential rotation, target updates with optimistic versions, provider verification, Local verification/disconnection, outcome sync and authenticated artifacts under `/api/browser-cloud`. Admins configure accounts; permitted runners dispatch; viewers read safe configuration and results.

`test/browser-cloud.mjs` uses an isolated database, official-protocol mocks and a real local Playwright websocket transport. `test/browser-biometrics.mjs` verifies mobile protocol integration. No live BrowserStack resources or hardware are created by these tests. Live account/device behavior requires your own configured credentials and capacity.
