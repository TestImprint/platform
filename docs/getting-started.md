# Getting started

Start with one small test that checks a real outcome in your application. You can configure more tools later. The [user guide](/docs/user-guide) explains the complete workspace.

Choose **Help and preferences → Take a tour** for a nine-step introduction. Use the arrow keys to move between steps and Escape to close. You can replay the tour without leaving your current page. If you already have tests, [import test files](test-case-import#import-test-files) from Playwright, pytest, .NET or Cypress.

## Use the workspace header

- **Breadcrumbs** show the current page and, on a case, its external ID when available. Follow **Test Cases** back to your filtered library.
- **Search workspace** opens with Ctrl K or ⌘ K. Search for a name, case code such as APM-852, or run ID. Use the arrow keys and Enter to open a result.
- **Active runs** separates running and queued tests. Open the list for progress, then select a run to see its results.
- **Favorites and recent** lets you pin up to 16 pages, including a saved case view. Select the view first, then choose **Add this page to favorites**. The last 12 visited pages are kept on this browser. Choose **Clear history** to remove recent items.
- **Notifications** shows recent failures, assignments, mentions and pending approvals you can access. Open an item to mark it read or choose **Mark all as read**. Read status and shortcuts are stored for this account and workspace on this browser.
- **New** opens a test case, API test, browser recording or suite. The menu shows actions your permissions allow.
- **[AI assistant](/docs/ai-studio)** can summarize a run, answer a failure question or draft test cases. Review the information before you send a request and choose which drafts to save.

Open **Help and preferences** for documentation, keyboard shortcuts and the tour. Choose **Light**, **Dark** or **System** for this account on this browser. Desktop **Focus mode** hides the sidebar until you exit it or reload. Small screens and Compact mode move shortcuts into Help and preferences.

### Refresh an open tab after an update

When **A new version is ready** appears, save any edits and finish recordings before choosing **Refresh now**. TestImprint reloads the same page, including its URL parameters and section. Unsaved work can be lost on reload.

**Remind me later** hides the prompt for this version in this tab for 30 minutes. To reopen it sooner, choose **Help and preferences → Check for updates**. If you lose connectivity, keep working in the open tab and check again when you're back online.

## 1. Choose your workspace and target

If you received a [workspace invitation](workspaces#inviting-members), open its link to sign in or create an account. The invitation selects your team and role. Otherwise, sign in or create an account at `/signup` with your email and password. Signup creates a personal workspace automatically. Check the active workspace in the sidebar.

If you own the workspace, [invite multiple people](workspaces#inviting-multiple-people) under **Settings → Team → Invite multiple**. Paste up to 100 addresses, choose one role for the batch and review which addresses are ready. Share each link privately. TestImprint sends no email.

For a shorter sidebar, open **Settings → Profile → Workspace view** and choose **Compact**. Expand **More tools** to find other pages or choose **Full** to restore the grouped sidebar. This [personal preference](workspaces#workspace-view) keeps your permissions unchanged.

Choose an application URL and a short journey, such as searching for a product. Use a test environment and dedicated test account. For sign-in, ask an owner/admin to create secret variables in **Settings → Environments**; select that environment when running the test.

## 2. Record the journey

1. On the dashboard, choose **Record a test**, or open **Cloud Recorder** under **Test library** in Full view or **More tools** in Compact view.
2. Enter the target URL or choose **Sample checkout** under **Quick start**, then select **Start recording**.
3. Click and type in the displayed remote browser to complete the journey.
4. Choose **Stop recording**, review the steps, enter a name, and choose **Save Flow**.

![Cloud Recorder showing a local demonstration checkout, a captured navigation and click, and the Save Flow controls](/docs/images/record-browser-flow.png "Demo workspace captured 2026-12-17. The callouts mark the starting URL (1), remote browser (2), recorded click (3), and Save Flow button (4). The sample order does not involve payment or an external service.")


The remote browser must be able to reach the application and has a separate sign-in session from your dashboard browser. See [Flows](/docs/flows) for editing and other recording options.

Prefer an API test? Open **Tests → New API test**, enter a method and endpoint, set the expected response assertions, and choose **Create API test**. See [API testing](/docs/api-testing).

## 3. Check a meaningful outcome

Open the saved flow, choose **Edit**, and add an **assert** action. Check expected text, a visible element, an input value, or an element count. Save the change. Successful clicks alone do not establish that the application behaved correctly.

Replace sensitive input literals with references such as `{{TEST_EMAIL}}` and `{{TEST_PASSWORD}}`. If the recorder produced `{{PASSWORD}}`, create that secret variable or change the reference to your environment's name. See [Environments](/docs/environments).

## 4. Run and review

Choose **Run flow**. Select an environment or ad-hoc URL and an execution target. The default browser settings are ready to use. Expand **Browser & runner** to change the browser, provider, runner, or device profile. Review **Run selection** and choose **Start run**.

![Run flow dialog with the demo storefront environment, execution target, browser settings and Start run action](/docs/images/flow-run-setup.png "Demo workspace captured 2026-11-18. 1 select the environment; 2 choose the target type; 3 expand browser and runner settings if needed; 4 start the execution after reviewing the selection. The target is an owned local sample application.")


Open the result and read its **Release gate**, step results, and evidence. If it fails, inspect the failed step and screenshot or captured state, correct the cause, and start a new run. Required quality review can keep the gate pending after actions finish.

The dashboard guide tracks three milestones: record a real flow, add an assertion, and get a verified pass. Demo examples help you explore but do not complete those milestones.

## Choose your next step

- Repeat related tests across targets: [Suites & schedules](/docs/suites).
- Combine manual checks and automation: [Releases & test plans](/docs/releases).
- Test responsive layouts, phones, or native apps: [Device profiles](/docs/devices) and [Device Lab](/docs/device-lab).
- Bring in existing automation: **Settings → Reporters**, then [Reporting](/docs/junit-reporting).
- To check selectors while recording, open **Settings → Add-ons** and review [Selector Advisor](/docs/flows#selector-advisor).
- Connect notifications or CI: **Settings → Integrations** and [GitHub Checks](/docs/github-checks).
- Explore the application or solve a problem: [User guide](/docs/user-guide) and [Troubleshooting](/docs/troubleshooting).
