# Native defect tracking

Connect ClickUp, Jira Cloud, Linear, or GitHub Issues in **Settings → Integrations → Defect tracking**. In **Failures**, select a failure and choose a tracker under **Linked defects**. Select **Create ClickUp task** or **Create defect**. The task or issue includes reproduction actions, browser and environment details, and links to the run and failure inbox. Workspace sign-in is required to open evidence.

## Connection setup

Members with **Manage integrations** can configure connections. **Manage defects** lets members create issues, refresh status and reopen a linked issue. All members can read stored issue links and status. API keys need `admin` scope for connection mutations and `write` scope for defect actions.

- **GitHub Issues:** enter `owner/repository` and a dedicated fine-grained personal access token with **Issues: read and write** permission for that repository. The repository must have Issues enabled. Tokens used for GitHub Checks are not reused or silently granted issue access.
- **Linear:** enter the team's UUID and a personal API key with access to that team and issue creation. Optionally enter an open workflow-state UUID to support reopening. The server verifies that the state belongs to the configured team and is not completed/canceled before applying it.
- **Jira Cloud:** enter `https://company.atlassian.net`, the API-token account email, a site API token, project key, and issue-type name (default `Bug`). The account needs Browse projects and Create issues; explicit reopening additionally needs Transition issues. Custom required creation fields must have defaults in the project. Optionally configure a numeric reopen-transition ID. The server verifies that this transition is currently available and leads to an open status. Self-hosted Jira and scoped-token cloud gateway URLs are not supported by this connector.

**Test access** verifies read access to the destination without creating anything. Write permissions are exercised when you explicitly create a defect. Edit a connection to rotate its token. Once a failure has been linked, add a new connection to target a different List, project, repository, or team. Disabling a connection retains its issue history and stops synchronization and defect actions.

Credentials are encrypted server-side using `ENVIRONMENT_SECRET_KEY`. API responses never include tokens. Retain this key when restoring a deployment; changing it without re-entering tokens makes stored credentials unreadable.

### Connect a ClickUp List

1. In ClickUp, choose an active List. Right-click the List in the sidebar, choose **Copy link**, and take the [numeric List ID](https://developer.clickup.com/reference/getlist) from the end of the link.
2. In **Settings → Apps** in ClickUp, copy a [personal API token](https://developer.clickup.com/docs/authentication) for a user who can read the List and its tasks, create tasks, and update them. If the List requires custom fields, configure defaults before creating tasks.
3. In TestImprint, open **Settings → Integrations → Defect tracking → Connect issue tracker**. Choose **ClickUp** under **Tracker**. Enter a **Connection name**, the **List ID** digits and the **API token**.
4. To allow reopening, enter an existing open or active status name under **Reopen status**, such as `In progress`. The name must match a status on this List, ignoring case. Leave it blank to omit reopening.
5. Choose **Save issue tracker**, then **Test access**. This checks that the List is active and any configured reopen status is available.

Use **Refresh status** to read the linked task. When a failure is active and the linked task is Done or Closed, use **Reopen ClickUp task** to apply the configured status. Keep the task in its original home List.

## Linked status and recurrence

Each failure cluster has one durable issue link per connection. Repeated clicks and recurring failures reuse the same link. The failure card shows the tracker's latest status alongside TestImprint triage. **Refresh status** checks it immediately; enabled connections are also polled in bounded batches by the server watchdog (at most five links per tick, each due after five minutes).

Closing an issue in a tracker does **not** resolve its TestImprint failure. A new passing verification run is still required. A recurring failure reopens its canonical triage and retains the existing issue. If the tracker is closed, **Reopen tracker issue** performs an explicit remote transition for that linked issue. No automatic remote reopening or closing occurs.

## Evidence export and interrupted creation

Input values, screenshots, and replay files are not uploaded. Known encrypted environment secrets are redacted from exported titles and descriptions. You can opt in to additional authenticated screenshot links; these remain workspace-protected links rather than image attachments or public shares. The tracker shows the issue's title and description to its users, so choose a destination appropriate for the failure context.

An issue reservation is saved before any remote create request. If a request times out or the process stops after sending it, the reservation becomes **uncertain**. **Find created issue** reconciles the existing remote issue using its saved marker (or Linear's deterministic UUID). TestImprint does not send another create request while that outcome is uncertain, including while a provider's search index catches up. Definite rejected requests can be retried explicitly after fixing credentials or project settings. Do not delete the durable link to work around an uncertain result.

For ClickUp, choose **Find created task**. TestImprint searches up to 500 tasks, including closed tasks, in the configured List from five minutes before the original request. Keep the marker on its own line in the task description. If the search cannot identify a single matching task, check the List directly before taking further action.

## API

All endpoints are workspace-scoped and authenticated:

- `GET /api/defects/connections`
- `POST /api/defects/connections` accepts `{name, provider, token, config}`. Choose `clickup`, `jira`, `linear`, or `github`. For ClickUp, use a string List ID, for example `{"listId":"123456789","reopenStatus":"In progress"}`. The optional status is limited to 100 characters.
- `PATCH /api/defects/connections/:id` — rotate token, edit settings, or enable/disable.
- `POST /api/defects/connections/:id/verify` — read-only destination check.
- `GET /api/defects/clusters/:id/links`
- `POST /api/defects/clusters/:id/issues` — `{connectionId, includeEvidenceLinks: false}`.
- `POST /api/defects/links/:id/refresh`
- `POST /api/defects/links/:id/reopen` — explicit action for an active failure.

`npm run test:defects` uses an isolated database and mocked HTTP for all providers. It verifies duplicate prevention, interrupted creation, token encryption/redaction, role and workspace boundaries, remote status, and recurrence handling without creating real tracker resources.

Provider references: [GitHub Issues REST API](https://docs.github.com/en/rest/issues/issues), [Jira Cloud issues](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issues/), [Jira issue search](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-search/), [Linear GraphQL API](https://linear.app/developers/graphql), [Linear issue input schema](https://studio.apollographql.com/public/Linear-API/variant/current/schema/reference/inputs/IssueCreateInput).
