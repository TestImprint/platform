# Importing and syncing test cases and suites

Choose **Sync** on **Test Cases** or **Suites** to compare definitions with a [Qase project or local files](#sync-cases-and-suites). You can bring cases and nested suites into TestImprint, send changes back, or do both in one review.

For a one-time case import, open **Test Cases → Import** and choose a source.

- **[Test files](#import-test-files)** — preview tests from Playwright, pytest, .NET, Cypress or XML and pick the cases to save.
- **TestImprint native JSON** — for moving cases between TestImprint workspaces (lossless round-trip).
- **Generic CSV** — a portable format you can export from almost any TCM tool.
- **[Qase](#qase-import)** — select cases from a connected project and optionally publish individual results to an existing Qase run.
- **TestRail** — direct API integration. See [TestRail import](#testrail-import) below.

For other tools such as PractiTest, Xray, TestLodge, qTest and AllureTestOps, export to CSV and choose **Generic CSV**. The remaining vendor options in the picker return HTTP 501.

## Import test files

1. Open **Test library → Test Cases → Import → Import test files**. Choose your framework under **Source type**.
2. Select up to 50 UTF-8 files with distinct names, totaling at most 4 MiB. Each batch can contain up to 1,000 cases and suites. The server reads definitions without executing the files. Remove secrets from test names, descriptions, steps and tags before upload.
3. Review the names, file, suite path and step counts. New cases are selected by default. Clear any you want to leave out.
4. With **Edit suites**, you can keep suite structure. The importer reuses matching names under the same parent and creates any missing suites. If several suites at that level share a name, rename them or clear the option.
5. Select **Import selected cases**. The import saves definitions in the current workspace. It does not run tests or publish results.

| Source | What the importer reads |
| --- | --- |
| Playwright JavaScript or TypeScript | Literal test and describe titles, tags and `test.step` labels |
| pytest Python | Test functions and methods, test classes, docstrings and literal Allure step labels |
| .NET C# | Choose xUnit for Fact or Theory, NUnit for Test or TestCase, or MSTest for TestMethod or DataTestMethod |
| Cypress JavaScript or TypeScript | Describe blocks, literal test names and `cy.log` labels |
| JUnit XML and xUnit.net XML | Suite and case definitions. For execution results, use [JUnit reporting](junit-reporting). |

Dynamic tests can be omitted. Parameterized Python and C# methods import once per declaration. The importer uses embedded TestImprint IDs when present. Otherwise it derives IDs from file names, suite paths and declarations. Renaming a file or test can create a new case. A matching title alone never authorizes replacement.

To update an existing case, enable **Allow replacing matching cases I select** and select it explicitly. Inspect the original name if it differs. This replaces its definition and ordered steps. Cases linked to other sources such as Qase stay protected. If someone edits a case after preview, select the files again to refresh the comparison.

## Sync cases and suites

Sync requires both **Edit test cases** and **Edit suites**. Each sync starts with a preview. It covers suite names, descriptions, hierarchy and membership, plus case titles, descriptions, status, priority, tags, ordered instructions and expected results. [Suite execution settings](suites), flow code, schedules and recorded outcomes stay separate.

### Preview and apply

1. Open **Test Cases → Sync** or **Suites → Sync**. Both compare the active workspace. Choose **Qase** for an enabled project or **Local files** for specs or XML.
2. Select **Preview changes**. Search or filter the list. Open **Compare details** to inspect the two versions of a case or suite.
3. Choose **Pull** to write the source version to TestImprint, or **Push** to write the workspace version to Qase or a download. You can mix directions across items. A selected case brings along any required new parent suites.
4. Select **Review changes**. Check the destinations and required parents. If prompted, confirm replacements, then select **Apply changes**. Check the final counts, warnings and errors.
5. For a file sync, choose **Download ZIP** or save each file before closing, even after a pull. Review the changes and keep the embedded TestImprint IDs for the next comparison.

| Preview state | What to do |
|---|---|
| **Pull** or **Push** | Review a new item or a suggested direction. **Select visible pulls** and **Select visible pushes** use the current filter. |
| **Conflict** | Compare both versions, then choose which one to keep or leave the row out. Bulk selection leaves conflicts for individual review. |
| **In sync** | No action is needed. |
| **Missing** | A linked item is absent on one side. Sync keeps the remaining copy. Deletions never propagate. |
| **Blocked** | Read the reason before continuing. For an unconfirmed Qase write, inspect the project directly. |

If the workspace or source changes during review, preview again. Sync tracks links by source and project. Matching titles alone do not link two existing items.

### Compare local files

Choose a **File format** and a stable **Project name**, such as `Storefront`. Select **Compare files** and choose the current files. Use **Start a new export** to create fresh files from selected workspace definitions. Use a separate project name for a new copy if you want to preserve existing links.

The browser uploads file contents to the TestImprint server for processing in memory. No local runner account or checkout access is required. TestImprint does not execute the files or write to your disk. It saves selected definitions and links. Review files for sensitive content before uploading.

| Format | What TestImprint reads | What you get back |
|---|---|---|
| **Playwright** | Literal `test.describe` and `test` titles in JavaScript or TypeScript specs, plus `test.step` labels. | Updated titles and sync comments, with existing test bodies and hooks preserved. |
| **Cypress** | Literal `describe`, `context`, `it` and `specify` titles, plus `cy.log` labels. | Updated titles and sync comments, with existing test logic preserved. |
| **JUnit XML** | `testsuite` groups and `testcase` entries in a `testsuites` or `testsuite` document. | A fresh definition file with cases marked skipped. |
| **xUnit.net XML** | Assemblies, collections and tests in an `assemblies` or `assembly` document. | Skipped definitions with embedded parent IDs to preserve deeper hierarchies. |

For specs, use literal titles and inline callbacks. Generated tests, loops and computed names may be skipped. Editing a manual step updates metadata. New tests use `.skip` placeholders. Implement the test body before removing `.skip`. Move existing declarations between suites or files in your editor, then upload the revised files.

XML sync reads definitions only. Keep exported XML separate from your original execution reports. Use [JUnit reporting](junit-reporting) to import actual outcomes and report metadata.

For the next sync, upload the downloaded versions with the same format and project name. Keep each `testimprint:v1` comment with its definition. Removing IDs or uploading older files can lead to new or conflicting entries.

### Sync with Qase

[Connect a Qase project](#connect-a-project) with access to read cases and suites. Pushing requires permission to create or update those definitions. Check the project code before applying changes. An earlier one-time Qase import may require choosing a direction on the first sync because there is no shared revision yet.

Sync uses the workspace's Qase status and priority options when available. If TestImprint warns that it used default mappings, review those fields before applying. Pulls keep step text and [Qase nesting for display](#review-grouped-steps). Nesting alone does not count as a sync difference. Edit shared, nested, Gherkin or data-bearing steps in Qase to preserve their original structure. Custom fields, parameters, attachments and preconditions or postconditions stay in Qase. To move a case out of a suite to the project root, make that change in Qase and pull it.

Qase writes apply individually. If a write fails, TestImprint stops the remaining writes and keeps successful changes. A pending or unknown delivery blocks another write for that link. Check the item in Qase before deciding what to do next. If a single matching item appears after an unconfirmed creation, compare both versions, then choose **Pull** to confirm its link. While a creation remains unconfirmed, new imports of the same kind are blocked to prevent duplicates. A confirmed rejection can be corrected and previewed again. The automated checks use simulated Qase responses. **Test Qase access** checks the connected project without writing to it.

### Local folders and the CLI

Use a workspace API key with the `write` scope. Preview with `testimprint sync playwright --project checkout --dir tests --direction both`. The command sends matching files to the configured TestImprint server. Review the starred changes, then repeat the command with `--apply <revision> --output checkout-linked`. Choose a new output directory outside the source tree. Merge the reviewed files back into your project and keep the ID comments. The CLI skips conflicts and missing items. Resolve them in the app.

The same command accepts `cypress`, `junit` or `xunit`. For Qase, use `testimprint sync qase --project SHOP --direction both` with your connected project code. To apply, repeat with `--apply <revision>`. Use `--direction pull` or `--direction push` for one direction only.

### Sync limits

- Up to 1,000 cases and suites combined on each side, with up to 12 suite levels.
- Up to 50 distinct UTF-8 files totaling 4 MiB. Choose one format per comparison.
- Up to 50 Qase writes per sync, including required parent suites.
- Titles up to 200 characters, descriptions up to 65,536 characters and up to 1,000 steps per case.

See the [sync API](api-reference#case-and-suite-sync) for request formats and revision checks.

## Export

Open **Test Cases → Export** for a one-time download.

| Format | Status |
| ------ | ------ |
| JSON | ✅ ready — native, lossless, round-trips back into TestImprint |
| CSV | ✅ ready — flat, portable |
| Playwright JS or TS, Cypress JS, pytest, xUnit C#, NUnit or MSTest | Skipped test templates with case details and ordered steps |
| JUnit XML or xUnit.net XML | Definitions marked skipped, without run history |
| XLSX / PDF / HTML | Planned |

Implement each exported template before enabling it. Keep the embedded TestImprint comments for reimport. One-time exports do not include the original source code. For edits to existing Playwright or Cypress scripts, use [Sync](#sync-cases-and-suites) with the original files.

Exports default to the full workspace. Both optional filters apply when used together.

- **Select suite** includes direct members and cases linked to flows in that suite.
- **Limit to cases shown in the list** restricts the download to the currently displayed cases.

## CSV format

The CSV uses one row per `(test case, step)`. Test cases without steps emit one row with empty step columns. The header is required; column order doesn't matter, only header names.

```csv
id,title,description,status,priority,tags,flow_name,step_position,step_instruction,step_expected_result
tc_abc123,User can log in,"Smoke check on the auth flow.",active,high,smoke|critical,Login flow,0,Open the home page,The login button is visible
tc_abc123,User can log in,"Smoke check on the auth flow.",active,high,smoke|critical,Login flow,1,Click the login button,The login form appears
tc_abc123,User can log in,"Smoke check on the auth flow.",active,high,smoke|critical,Login flow,2,Submit valid credentials,User lands on the dashboard
tc_xyz789,Logout works,,active,medium,smoke,Login flow,0,Click the avatar then Logout,The user is redirected to /login
```

### Columns

| Column | Required | Notes |
| ------ | -------- | ----- |
| `id` | optional | Used by **Replace matching test cases** to find an existing case. Leave blank for new cases. |
| `title` | **required** | The test case title. |
| `description` | optional | Longer context. Newlines and commas inside the cell must be wrapped in `"…"` per RFC 4180. |
| `status` | optional | One of `draft`, `active`, `archived`. Defaults to `draft` if missing or unrecognised. |
| `priority` | optional | One of `critical`, `high`, `medium`, `low`. Defaults to `medium`. |
| `tags` | optional | Pipe- or comma-separated. e.g. `smoke|critical` or `smoke,critical`. |
| `flow_name` | optional | Informational only at import time. The link to a flow is set inside TestImprint after import. |
| `step_position` | optional | 0-based index of the step within its case. Steps are sorted by position on import. |
| `step_instruction` | optional | The action to perform. Empty rows have no step. |
| `step_expected_result` | optional | What should happen after `step_instruction`. |

### Quoting and encoding

- UTF-8 (with or without BOM) is supported.
- Embed double-quotes by doubling them: `She said ""hello""`.
- LF, CRLF, and CR line endings are all accepted.

## JSON format

The native JSON shape is:

```json
{
  "$schema": "testimprint/test-cases/v1",
  "exportedAt": "2026-04-30T08:30:00.000Z",
  "testCases": [
    {
      "id": "tc_abc123",
      "title": "User can log in",
      "description": "Smoke check on the auth flow.",
      "status": "active",
      "priority": "high",
      "tags": ["smoke", "critical"],
      "flowName": "Login flow",
      "steps": [
        { "position": 0, "instruction": "Open the home page", "expectedResult": "The login button is visible" },
        { "position": 1, "instruction": "Click the login button", "expectedResult": "The login form appears" },
        { "position": 2, "instruction": "Submit valid credentials", "expectedResult": "User lands on the dashboard" }
      ]
    }
  ]
}
```

The importer also accepts a bare array of test-case objects without the envelope, so you can hand-author a small import without the `$schema` / `exportedAt` keys.

## Qase import

Each TestImprint workspace can connect to one Qase project at a time. Members with **Manage integrations** can configure the connection. **Edit test cases** allows browsing and importing cases. Publishing results requires **Review results**. All members can read the saved project details and delivery history.

### Connect a project

1. Obtain a [Qase API token](https://developers.qase.io/docs/prerequisites) that can read the project and its cases. Publishing also requires permission to submit results to a run.
2. In **Settings → Integrations → Qase**, choose **Connect Qase**. Enter the **Qase project code** (2–10 letters, for example `SHOP`) and the **Qase API token**.
3. Choose **Verify and save**. Confirm the project name and code. TestImprint verifies project access, encrypts the token on the server and enables the connection. **Test Qase access** checks the saved credentials without publishing a result.

Use **Edit Qase** to replace the token. **Disable Qase** pauses imports and publishing. **Disconnect Qase → Confirm disconnect** removes the saved token. Both actions keep imported cases and local results. Only connect a given project code to the same Qase workspace, since the code and case number identify the source.

### Select and import

1. Choose **Import test cases from Qase** in the connected project's settings, or open **Test Cases → Import → Import from Qase**.
2. Search by title or leave the search empty for the whole project. Set **Rows per page** to 20, 50 or 100. Already imported cases are skipped unless you enable **Replace matching test cases** before selecting them.
3. Use **Select page** to check all eligible cases on this page. For a range, click the first case and Shift-click the last on the same page. To include every page of the current search, choose **Select all 836 results** (the number changes with your search).
4. Choices stay checked across pages and searches. Open **Review selection** to remove individual cases or choose **Remove this page**. **Clear selection** clears all pages and searches.
5. Choose **Import selected cases**. If replacement is enabled, check the match count before choosing **Confirm replacement**. This overwrites local details and steps for matching project codes and case numbers.

**Cancel selection** keeps your previous choices while TestImprint is gathering results. During import, **Stop after batch** lets the current batch finish. Completed imports stay saved. If you stop or a batch fails, review the remaining selection and check the counts before retrying.

To keep suite relationships, use **Test Cases → Sync → Qase → Preview changes**. Select **Pull** for the cases and suites you want, review the required parents and apply. Choosing only pulls leaves Qase unchanged. See [Sync with Qase](#sync-with-qase) for field mappings and limits.

Case `SHOP-7` gets the external ID `qase:SHOP:7`. TestImprint keeps up to 200 characters of the title, includes preconditions and postconditions in the description, and imports tags, priority and status. It uses Qase's default numeric priority and status mappings, so review these values if your Qase workspace has customized them. Steps retain their order and nesting, with data in the instructions and expected results kept separately. Steps with no action use the Gherkin text when available. Attachments and custom fields stay in Qase.

### Review grouped steps

Open an imported case in **Test Cases**. Under **Test steps**, **Grouped** lets you expand nested steps, setup, teardown and repeated checks. **Automation detected** is a hint based on step names. It leaves the case's automation status unchanged. Choose **All steps** to see every instruction in order or edit individual steps.

Older imports may lack nesting information. TestImprint groups recognizable step names locally without contacting Qase or saving guesses. With **Edit test cases**, choose **Restore nesting** in the grouped view to read the linked case once from the enabled Qase project. TestImprint saves the nesting only if every instruction and expected result matches in order. Step IDs, text and history remain intact. If the steps differ, review the differences before considering a replacement.

### Draft manual steps with AI

1. With **Edit test cases**, choose **Draft manual steps**. Check the provider shown. If AI is unavailable, a member with **Manage integrations** can configure it in **Settings → AI providers**.
2. Review the saved title, instructions and expected results for sensitive information. **Generate preview** sends that text to the displayed provider. TestImprint removes appended Qase data fields and masks common sensitive values, but masking can miss details.
3. Check warnings and compare every suggestion with the source. Look for combined or missing actions and verify any inferred outcomes. Fill in missing expected results only when you can confirm them. Edit the title and steps, add or remove steps, or choose **Discard preview**.
4. Choose **Save manual draft** to create a separate local case, then **Open manual draft** to inspect it. The original case and Qase project stay unchanged. If saving is unconfirmed, check the test library before trying again.

The preview accepts up to 1,000 saved steps and 24 KiB of source text. It suggests up to 50 steps. Generating a preview neither runs the test nor saves a case.

### Publish one result

1. Open the imported case and record a passed or failed result. In **Qase results**, select the manual or automated **Result to publish**.
2. Enter the numeric **Qase run ID** of an existing run in the connected project. Choose **Review publication** and check the case number, run and outcome.
3. Select **Publish to Qase**. Qase receives the case number and outcome. Notes, screenshots and replay files stay in TestImprint.

Delivery history shows each local result and its destination run. **Sent** prevents a second submission of that result to the same run. For **Pending** or **Delivery unknown**, check the run in Qase. The original request may have succeeded, so TestImprint blocks resending it. If Qase explicitly rejects the submission, fix the issue before trying again.

Publishing requires a verified Qase case link. A matching ID in a CSV or JSON file alone cannot establish that link. If a file import replaced the case, reimport through Qase with replacement enabled to restore it. See the [Qase API reference](api-reference#qase).

## TestRail import

The TestRail adapter pulls cases directly from your TestRail instance over their REST API — no file export needed.

### Setup

1. In TestRail, go to **My Settings → API Keys** and generate a key. Copy it.
2. In TestImprint, open Test Cases → **Import** → pick **TestRail** from the source dropdown.
3. Enter:
   - **TestRail URL** — e.g. `https://acme.testrail.io`. Include the scheme; trailing slash is optional.
   - **Email** — the email associated with your TestRail user.
   - **API key** — the value from step 1.
4. Click **Connect**. TestImprint calls TestRail's `get_projects` and renders a project picker on success.
5. Pick a project. If it's a multi-suite project, a suite picker appears. Single-suite projects auto-select the only suite.
6. Optionally tick **Replace matching test cases** if you're re-importing after edits in TestRail.
7. Click **Import test cases**.

Credentials are sent over once per import and **never stored** on the TestImprint side. If you'd like background sync (poll TestRail on a schedule, push back execution results), file a request — that's a separate stored-integration feature.

### How TestRail data maps to TestImprint

| TestRail field | TestImprint field | Notes |
| -------------- | -------------- | ----- |
| `title` | `title` | Prefixed with the section path (e.g. `Auth > Login > User can sign in`) so folder hierarchy isn't lost. |
| `id` | `externalId` | Stored as `testrail:<id>` so re-imports with **Replace matching** find the same row. |
| `priority_id` | `priority` | 1→low · 2→medium · 3→high · 4→critical · 5→archived (TestRail's "Don't test"). Custom priority renames in TestRail keep their numeric ids and map the same way. |
| `refs` | `tags` | Comma- or semicolon-separated. e.g. `JIRA-123, JIRA-456` becomes two tags. |
| `custom_steps_separated` | `steps` | Each row becomes a TestImprint step with its own expected result. Preferred path. |
| `custom_steps` (text blob) | `steps` | Split on numbered prefixes (`1. … 2. …`) or blank lines. |
| `custom_preconds` | `steps` | Used as a fallback when neither structured nor blob steps are present. |
| sections (folders) | — | Flattened into the title. Sub-sections are joined with ` > `. |

### What the adapter doesn't do (yet)

- **Custom fields beyond `refs` and steps** — TestRail lets you define arbitrary `custom_*` fields. They're skipped on import.
- **Attachments** — eagerly downloading attachments per case would balloon the import payload. Skipped.
- **Test plans, runs, milestones** — those are *execution* data, not test cases. Out of scope for this importer.
- **Two-way sync** — this is a one-shot pull. **Replace matching** lets you re-run to absorb edits, but TestImprint-side changes don't push back to TestRail.

### Troubleshooting

- **"TestRail rejected the credentials (401)"** — your URL is reachable but the email + API key combination was refused. Confirm you copied the API key fully (they're long), and that the email matches the user that owns the key.
- **"TestRail responded 404"** — usually means the URL is wrong. The expected shape is `https://<your-instance>.testrail.io` with no path suffix. The adapter appends `/index.php?/api/v2/...` itself.
- **"fetch failed" / `ENOTFOUND`** — DNS or networking issue between TestImprint's server and your TestRail. Self-hosted TestRail behind a VPN or firewall isn't reachable from the cloud TestImprint; set up a private connector or use the CSV export path instead.
- **Missing cases after import** — TestRail paginates at 250 cases per page. The adapter walks all pages up to a 12,500-case ceiling. If you have a single project with more than that, file a request and we'll raise the cap.

## Replace matching test cases

For [Qase](#qase-import), replacement matches the project code and case number. Without replacement, Qase skips existing cases.

For CSV, native JSON and TestRail, the importer checks for an existing test case when replacement is enabled. Framework files use the [preview and matching rules](#import-test-files) above.

1. If the imported row has an `externalId` (from a TestImprint export, or a `testrail:<id>` tag from the TestRail adapter), look for a workspace test case with that exact externalId.
2. Otherwise fall back to matching by case-sensitive title within the workspace.

A match is **fully replaced** — its steps are dropped and re-created from the import — so this is the right toggle when you've edited test cases in your source tool and want to push the new state into TestImprint. Without the toggle, the importer creates fresh test cases for every row.

## Migrating from another tool

For direct imports, follow [Qase import](#qase-import) or [TestRail import](#testrail-import).

For other tools, use CSV.

1. Export your test cases from your source tool to CSV.
2. Rename the columns to match the [CSV format](#csv-format). Lay out one row per step under the same `title` to group them on import.
3. Open Test Cases → **Import** → pick **Generic CSV** → upload.
