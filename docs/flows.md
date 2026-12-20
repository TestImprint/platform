# Flows

A **flow** is a saved test that defines a sequence of browser, API or mobile steps. A run records one execution of a test. Suites group tests together.

## Finding a test

Open **Tests** in the sidebar. Search by test or suite name, or press **/** to focus search. Combine a type or suite filter with **Failing** to see tests whose latest run failed or ended in error. **Never run** shows tests with no results.

Tests with a failed or errored latest run appear first by default. The colored marks show up to ten runs from oldest to newest, with the number that passed alongside. On desktop, select **Test name**, **Last 10 runs** or **Latest run** to sort by name, pass rate or time.

Select a test to preview its steps and suite memberships. Select a history strip to open **Run history** with the newest run first. Open any run to inspect its results, or press **Escape** to return to the filtered list.

Use **Record test**, **New API test** or **Generate with AI** to create a test. On small screens these actions are under **New test**. Creation and execution actions depend on your workspace permissions.

## Recording a flow

In the hosted beta, record on your device with one of the private previews. Use test accounts and review field values, URLs and selectors before sharing a recording.

### Chrome extension recorder

1. Extract Browser Recorder 1.1.2 or later. In `chrome://extensions`, enable **Developer mode**, choose **Load unpacked** and select the folder containing `manifest.json`.
2. In the recorder settings choose **Use TestImprint Cloud** and save. For self-hosting, enter your server origin instead. Sign in to the dashboard in the same Chrome profile. Keep a dashboard tab open for Cloud saves.
3. On the site you want to test, select **Start recording** in the popup. Perform the actions, reopen the popup and stop recording.
4. Review the steps and give the flow a name. Check the destination workspace and, in Cloud, choose a project or leave it unassigned. Select **Save flow**.

If the dashboard is closed, the extension keeps your draft. Reopen the dashboard and try again. If you changed accounts or workspaces, reopen the extension and confirm the destination.

### Desktop Recorder in the hosted beta

Use Desktop Recorder 0.1.1 or later with the `testimprint://` handler registered. Sign in with a password or personal Google account. You need permission to edit both flows and suites.

1. Open a suite and select **Open desktop recorder**. Allow your browser to launch the app within one minute.
2. In **Web** mode, record a short browser flow, stop and review the steps. Select **Publish** within 15 minutes. The flow inherits the suite’s project.
3. Return to the suite and select **Refresh flows**. If the connection expired, launch the recorder again from that suite.

Native and terminal recordings stay local. Cloud excludes element thumbnails and captured variable previews. A capture reads the current value during replay. Recording does not start a test run.

### Cloud recorder

The following server-side recorder is available in self-hosted installations. The hosted beta uses the local recorders described above.

Open **Test library → Cloud Recorder** or choose **Record a test** on the dashboard. Each recording opens a fresh Chromium session on the server. The server needs access to the site, and you may need to sign in again.

1. Enter a **Starting URL** or choose an environment under **Quick start** to fill in its base URL. To practice without making a real purchase, choose **Sample checkout**.
2. Select **Start recording**. In **Interact** mode, click and type in the remote browser. Press **Tab** after typing to capture a field, or **Shift+Tab** to return to the recorder controls.
3. Use **Inspect** to highlight an element or select text without adding steps. Press **Esc** to resume interacting.
4. Choose **Stop recording**. Under **Recorded steps**, edit any selector or value that needs adjusting. Choose **Save** for each edit, then enter a flow name and choose **Save Flow**.

**Start over** asks before discarding a recording. If the connection drops after you capture steps, you can still review and save them before leaving the page.

## Selector strategy

Cloud Recorder first looks for a unique ID. It then checks `data-testid`, `data-test`, `aria-label` and `name` on eligible elements. It can use a parent and a structural path when it needs more context. A selector like `button:nth-of-type(2)` may target a different button after a layout change.

### Selector Advisor

1. In the intended workspace, a member with **Manage add-ons** opens **Settings → Add-ons → Review Selector Advisor**. Review the sample, choose **Install add-on**, then **Enable**. The advisor starts disabled.
2. Start a new **Cloud Recorder** session. The indicator next to the recording status confirms the advisor is active. Record a click, then select its selector in **Recorded Steps** to highlight the element and check for warnings.
3. For a unique match, the advisor can suggest a test attribute such as `[data-qa="checkout"]` when it identifies the same element in the current frame. It skips sensitive fields, existing ID selectors and selectors already using a preferred attribute. For multiple matches, narrow the selector or pick a specific element while editing.
4. Choose **Try in editor** and check the highlighted target. **Save** updates the step. **Cancel** keeps the original. Finish with **Save Flow**. You can also copy a suggestion without editing anything.

### Review a recording or saved test

Members with **Manage add-ons** can open **Settings → Add-ons**, review any included tool, choose **Install add-on**, then **Enable**. All four tools can run together. Start a new recording to pick up settings changes. Reopen a saved browser test to review its **Steps** with the latest settings.

| Tool | What to look for |
| --- | --- |
| **Repeat Click Detector** | Consecutive clicks on the same selector, URL, tab and frame within one second. Configure the interval from 100 to 5,000 ms. Keep both steps for an intentional double-click. |
| **Navigation Watch** | A recorded step starts using HTTP or changes hostname within a tab and frame. Check unexpected destinations before entering data. You can turn off either warning. |
| **Assertion Coach** | When recording stops, look for a missing browser assertion after the last action. Turn off **Check after the last action** to accept any browser assertion in the step list. |

In Cloud Recorder, choose **to review** to jump to the first flagged step. In a saved test, choose a step number in **Add-on review**. To check a visible result, choose **Draft assertion**, enter a selector such as `[data-qa="receipt"]` and choose **Add to draft**. Review the new step and save, undo or cancel the edit.

Advice covers the displayed browser steps. It does not inspect nested branches, replay redirects or run tests. Warnings never block saving or change a test result.

### Sharing recorder rules

Use **Configure** to set an ordered list of 1–8 test attributes and toggle warnings for positional selectors and multiple matches. Choose **Export JSON** to share a definition. A member with **Manage add-ons** in another workspace can choose **Import JSON**, review its settings, and install it offline. Use a distinct ID to keep multiple configurations. See the [add-on format](/docs/api-reference#workspace-add-ons) for a complete example.

A workspace can store up to 20 add-ons and enable one configuration per capability. Replacing or configuring a definition saves the previous revision for **Roll back**. After updating or rolling back, enable it again. Removing an add-on leaves saved flows intact. Add-ons use built-in rules. They run no imported scripts and send no data to external services for advice.

## Editing flows

Select a test and choose **Open test** to edit its definition.

- **Rename** - click the title to edit.
- **Reorder steps** - drag the handle on the left of each step row.
- **Edit a step** - change the selector, action type, or input value inline. Variable references like `{{VAR_NAME}}` are interpolated at run time when the flow runs in an environment that defines them.
- **Delete a step** - click the trash icon. The remaining steps re-index automatically.
- **Re-record** - start a fresh recording from the same flow page; existing steps are replaced.

### Check a browser outcome

Open **Steps**, choose **Edit**, add a step and select **assert**. For example, after submitting an order, use **Text contains** on the confirmation heading and **Element is absent** on the error alert. A passing click alone cannot confirm that checkout succeeded.

| Check | What passes |
| --- | --- |
| Element exists | At least one match, even if hidden |
| Element is visible | The first match is visible and contains any optional text you entered |
| Element is absent | No matches, including hidden elements |
| Element count equals | Exactly the specified number of matches. Zero is valid |
| URL contains | The current page or frame URL contains a literal, case-sensitive substring such as `/orders/`. No selector is needed |
| Text equals or Text contains | The first matched element has the expected text or contains the nonempty substring |
| Input value equals | The first matched field contains exactly the specified value, including an empty string |

Counts and absence checks inspect the page at that step. If an update is asynchronous, wait for its completion indicator first. A hidden dialog still exists in the DOM, so hiding it will fail an absence check.

An unknown action or assertion fails execution. Automatic selector healing cannot redirect a failed check to a different element. AI-generated tests must finish with a successful assertion before the agent can mark generation complete. A cancelled recording can still be saved as partial work. Review the steps and add a final assertion before relying on it.

## Running a flow

Choose **Run** in the list, **Configure run** in the preview or **Run flow** in the editor. Start with an **Environment** or **Ad-hoc URL** and the **Target type**.

- For a browser target, expand **Browser & runner** to pick the browser, provider, [private location](private-locations), or emulation profile if the defaults don't fit.
- For a Device Lab target, select the device and, for a native run, the app build. Appium session options appear when the selected device supports them.
- Expand **Managed test data & authentication** when the flow needs those resources.

Check **Run selection**, then choose **Start run**.

When you choose an environment, the flow's recorded URLs are **rebased** onto the environment's `baseUrl`. So a step recorded against `https://prod.example.com/login` becomes `https://staging.example.com/login` automatically when run against `staging`. Path, query, and hash are preserved.

## Sources

Each flow has a `source` field that tracks where it came from:

| Source        | Description                                          |
|---------------|------------------------------------------------------|
| `web`         | Recorded via the Chrome extension                    |
| `cloud`       | Recorded via the cloud recorder                      |
| `manual`      | Manually constructed via the API                     |
| `playwright`  | Imported via the import API as a Playwright spec     |
| `cypress`     | Imported as a Cypress spec                           |
| `jest`/`mocha`/`vitest`/`custom` | Other reporter imports             |
| `demo`        | Demo data seeded by the onboarding flow              |

Tests created from external reports show **View runs**. Run these tests in their original framework and upload fresh results through **Settings → Reporters**. Imported API collections with executable steps can run directly from **Tests**.

## Linking flows to test cases

A flow can be associated with a [Test Case](test-cases). When a run finishes, the flow's status (passed / failed) becomes a recorded result on every linked test case automatically - that powers the **coverage** dashboard. You can also create a test case directly from a flow's detail page.

## Review existing browser tests after upgrading

Older runners could click the page instead of checking AI-generated text, accept the presence of an element as an absence or URL check, and treat an expected count of zero as one. This affected both passing and failing results. Earlier visibility checks could also ignore requested text.

### Identify tests to rerun

Use a consistent backup of the current SQLite database. Run the audit from a source checkout with project dependencies and Node 24 available.

```sh
node --import tsx scripts/audit-assertions.mjs /path/to/backup.db > assertion-review.json
```

The audit opens only the specified SQLite file in read-only mode. It checks current flows including setup and teardown, fragments, nested steps, and frozen definitions of internal runs. It also checks step results for legacy or healed assertions. It reports IDs, run status, reason codes and totals. It omits URLs, names, expected values, selectors, screenshots and DOM text.

A finding means a check needs review. The audit cannot prove what a past page displayed or distinguish every execution made before and after the upgrade. Counts with variables may resolve to legitimate positive values. The `runsWithoutDefinitions` total marks gaps in historical coverage. Review any affected releases whose evidence comes from those runs.

1. Match the workspace and flow IDs to the tests. For a flagged fragment, review tests that include it. For a flagged run, inspect its frozen steps.
2. Confirm each check describes the intended outcome. For an invalid action or assertion, correct it in the editor. Replace a recorded file name with a configured upload fixture when a test needs file contents.
3. Run affected tests on the updated workers in a safe environment. Check one known failure and one known success for each critical journey.
4. Keep the original history. Use the new verified results for release decisions.

Legacy generated steps using `action: "assertion"`, `assertion_type: "contains_text"` and `text_content` are read in memory as `action: "assert"`, `assertion_type: "text_contains"` and `value`. New saves use the canonical form. Loading a test and replaying a frozen definition leave the original records intact.
