# Workspaces and team management

A **workspace** is the multi-tenancy boundary in TestImprint. Every flow, suite, run, integration, environment, and API key belongs to exactly one workspace. Users can be members of multiple workspaces (their personal one plus any they've been invited to) and switch between them.

## How workspaces are created

- **At signup without an invitation** you get your own personal workspace. Its name defaults to the part of your email before `@`. You can customize the name during signup or rename it later.
- **Manually** - at **Settings → Team → New workspace**. The creator is the owner.
- **By invitation** you join an existing workspace with the assigned role. Signing up through the link creates no additional personal workspace.

## Roles

Each membership has a base role. A workspace owner can customize individual permissions for an admin, editor or viewer. The same person can have different access in each workspace.

| Base role | Default access |
|---|---|
| `owner` | All permissions, including membership, workspace settings, SSO, API keys, audit history and secret disclosure |
| `admin` | All configurable permissions, including quality policy, integrations and operations |
| `editor` | Test authoring, deletion, release planning, environments, scheduling, execution, review, sharing and defects |
| `viewer` | Read workspace content and inspect test evidence |

## Custom permissions

1. As the workspace owner, open **Settings → Team** and select **Permissions** beside a teammate.
2. Choose the base role first. Changing roles resets prior overrides. The **Default** option shows whether the selected role allows each action.
3. Choose **Allow** or **Deny** for individual actions, then **Save permissions**. Choose **Reset to role defaults** and save to remove all overrides.

For example, give a viewer **Execute runs** and **Review results** to let them run tests and triage failures while keeping test definitions read-only. To let an editor maintain flows without removing them, deny **Delete flows**. Teammates can see their custom permissions on their own row.

The following keys are available in the [member update API](api-reference). Each permission applies to the whole active workspace.

| Area | Permission keys | What they control |
|---|---|---|
| Flows | `flows:write`, `flows:delete` | Authoring, recording, lab checks and removal |
| Test cases | `cases:write`, `cases:delete` | Editing and importing cases, deleting cases and merging duplicates |
| Suites | `suites:write`, `suites:delete` | Suite organization, membership and removal |
| Planning | `planning:write` | Requirements, releases and test plans |
| Runs | `runs:execute`, `runs:review`, `runs:share` | Execution, manual results and triage, public share links |
| Schedules | `schedules:manage` | Create, edit and remove recurring suite runs |
| Defects | `defects:manage` | File, refresh and reopen issues |
| Environments | `environments:manage` | Edit environments and variables |
| Private locations | `locations:manage` | Connector setup and token rotation |
| Integrations | `integrations:manage` | Connections, devices, notifications and public dashboard settings |
| Add-ons | `addons:manage` | Install, configure, enable and remove recorder add-ons |
| Quality | `quality:manage` | Quality policy, approvals, testing services and data configuration |
| Operations | `operations:manage` | Backups, recovery, Git delivery, monitors and secret rotation |

Some actions require several permissions. Deleting a flow, suite or case also requires editing it. Removing a scheduled suite requires schedule management. Creating or editing a schedule also requires execution. Library sync requires both test case and suite editing. Release approval requires planning and quality management.

Read access comes with membership. Owner privileges cannot be delegated through overrides. Only the owner can change access. Changing a base role through directory provisioning also resets overrides. The audit log records the previous and new settings for each owner edit.

The server checks current permissions on each request. Refresh an open page to see new controls immediately. Suite schedules pause when next due if their last editor has lost execution or schedule management access. An authorized teammate can edit and restart them. Previously created public links remain valid until revoked or expired.

## Inviting members

1. Switch to the workspace you own and open **Settings → Team**.
2. Enter the teammate's email and choose **Viewer**, **Editor**, or **Admin**.
3. Select **Create invite link**, then **Copy link**. Share it privately with that person. TestImprint doesn't send email.

The link displays the team, role and invited email. New users choose **Create account**, set a password and select **Create account and join**. Existing users choose **Sign in** and then **Sign in and join**. If the workspace requires single sign-on, follow the identity provider prompt.

If you're already signed in, select **Join** to confirm or **Sign out and switch accounts** to use the invited address. The dashboard opens in the invited workspace. You keep your other memberships.

Each link works once and expires after 14 days. Creating a new link in the single-person form replaces any previous pending link for that email in this workspace.

### Inviting multiple people

1. As the owner, open **Settings → Team → Invite multiple** in the workspace you want people to join.
2. Paste up to 100 email addresses. Separate them with new lines, spaces, commas or semicolons.
3. Choose **Role for everyone**. The default is **Viewer**. Choose **Editor** or **Admin** if the group needs more access. Use separate batches for different roles.
4. Select **Review invitations**. Check the role and the addresses marked **Ready**. Use **Edit list** to correct an address or change the role before creating any links.
5. Confirm the number of invite links to create. Use **Copy link** beside an address to share that person's URL privately. **Copy all links** copies a list of addresses paired with their URLs. Keep that list private. TestImprint sends no email.

The review skips duplicate or invalid addresses, existing members and anyone with a pending or expired invitation. **Verify account** means more than one account matches that address. Check the intended account before inviting that person separately.

TestImprint checks eligibility again when you confirm. Existing links and roles stay unchanged, even if you repeat the batch. To share or renew an existing link, use [Pending invitations](#managing-pending-invitations).

### Managing pending invitations

As the owner, open **Settings → Team → Pending invitations** and find the recipient's email address.

- **View link** shows the current URL. Select **Copy link** to share it again. The URL and expiration stay the same.
- **Regenerate link** replaces a lost, exposed or expired link. Confirm to invalidate the old URL immediately. The new link keeps the same recipient and role and expires in 14 days. Copy and share it privately. TestImprint sends no email.
- **Revoke** cancels the invitation without issuing another link.

Expired invitations can be regenerated or revoked. Accepted and revoked invitations no longer appear in the list.

## Single sign-on with Microsoft Entra ID

Workspace owners set this up under **Settings → Single sign-on**. Use the same work address in TestImprint and Microsoft. Open the app at its configured HTTPS address and make sure your browser trusts the certificate.

1. In the [Microsoft Entra admin center](https://entra.microsoft.com/), register a single-tenant application for this workspace. Note the **Directory (tenant) ID** and **Application (client) ID**. Under **Token configuration**, add the optional `email` claim to the ID token.
2. Under **Certificates & secrets**, create a client secret. Copy its **Value** directly into TestImprint. Keep it out of chat and tickets. Record the expiration date for rotation.
3. Select **Add provider → Microsoft Entra ID**. Enter the IDs, secret value and allowed email domains, including your own. Select **Save connection**. The connection stays disabled.
4. Copy the **Web redirect URI** from TestImprint. In the Entra app registration, add it exactly under [Authentication → Web](https://learn.microsoft.com/en-us/entra/identity-platform/how-to-add-redirect-uri). Each provider has its own URI.
5. Select **Test connection** and sign in with the Microsoft account matching your workspace owner address. A successful test allows you to select **Enable**. Testing leaves your account and memberships unchanged.
6. Existing members, including the owner, select **Connect account** on this page while signed in. After that, enter your work email at sign-in and choose **Continue with Microsoft Entra ID**. New users can use Microsoft from their workspace invitation. A domain match alone never joins a team.

Password sign-in remains available for existing password accounts. Before disabling a provider, ensure members who joined through SSO have another way to sign in. Changing the secret, domains or identity provider settings requires a new test. Changing the issuer or client ID removes existing account links.

The same page supports OpenID Connect with a verified email claim and SAML 2.0. For SAML, supply the provider's metadata URL or its sign-in URL and signing certificate. Use the generated service provider entity ID and assertion consumer URL to register the app.

## Switching workspaces

The workspace switcher in the sidebar shows every workspace you belong to. Picking one re-mints your session JWT pinned to that workspace and reloads the page so all queries scope to the new workspace.

The active workspace is also displayed in the sidebar pill and in `/api/auth/me` as `activeWorkspace`.

## Workspace view

Open **Settings → Profile → Workspace view** and choose a layout. Your choice saves immediately and follows your account across workspaces. It leaves your permissions and other teammates’ views unchanged.

- **Full** shows grouped navigation, the first test guide, run activity, recent runs and all four work queues.
- **Compact** keeps Dashboard, Tests, Test Cases, Suites, Runs and Failures in the sidebar. The dashboard focuses on assigned failures and active runs. Expand **First test guide** for the checklist or **More tools** for other pages you can access, including Releases.

You can return to **Full** at any time. To change what a teammate can do, use [Custom permissions](#custom-permissions).

## Transfer ownership

Each workspace has one owner. To hand it over, open **Settings → Team → Workspace ownership**, select **Transfer ownership** and choose an existing admin. If the person is missing, check that they joined and that their role is **Admin**.

1. Review the effect on access, type the workspace slug and confirm your identity. Select **Request transfer**.
2. Tell the admin to open **Settings → Team** in the same workspace. TestImprint does not send an email. You stay in control until the admin accepts.
3. The admin selects **Review transfer**, checks the workspace, confirms their identity and selects **Accept transfer**.

Use your current account password or sign in again with this workspace’s SSO and confirm within five minutes. The owner can cancel and the recipient can decline. A request expires after 24 hours. Removing or demoting the recipient also invalidates it.

On completion the old owner becomes an admin. Both people’s custom permission overrides are cleared and their API keys for this workspace are revoked. Plan to replace those keys in integrations. Check that both people can sign in under the workspace’s SSO policy. The new owner can remove the former owner if they are leaving the team. The audit log records the handoff.

### Recover a workspace

If the owner is unavailable, an explicitly assigned super admin can use **Administration → Workspaces** to find the workspace and select **Recover ownership**. Choose an existing admin, explain the reason, confirm the slug and enter your local account password. Confirming immediately replaces the owner and cancels any pending request. The audit log records the operator, reason and both users. Keep passwords and other secrets out of the reason.

Recovery is disabled until the appliance operator assigns a super admin. This role provides access to the recovery directory and cannot be used to join a workspace, give yourself ownership or bypass acceptance for a workspace you own. Workspace admins cannot assign this role. If there is no eligible admin, recovery cannot proceed.

## Removing members

The owner can remove any other member from the team list. To leave as owner, transfer ownership first and ask the new owner to remove you.

## API keys

API keys (`qvk_...`) authenticate non-browser clients: the [CLI](cli), CI scripts, custom integrations. They use Bearer auth on every request:

```http
Authorization: Bearer qvk_d56e94e5cf7d49d7d0...
```

Key properties:

- **Workspace-scoped** - pinned to the workspace where they were minted. Switching workspaces in the UI doesn't affect existing keys.
- **Permission-limited** - requests must satisfy both the key scopes and its creator’s current workspace permissions. Removing the creator’s membership or reducing access also affects their keys.
- **Hashed at rest** - only the prefix (`qvk_xxxxxxxx`) is stored unhashed for display; the full token is shown exactly once at creation.
- **Last-used tracking** - every authenticated request updates `lastUsedAt` (best-effort).

To create a key: **Settings → API Keys → New key**, give it a descriptive name (e.g. `ci-staging`), copy the secret. To revoke, delete the row.

If a key leaks, delete it immediately - there's no rotation in place. The next request with that token will get `401 Unauthorized`.

## Environment overrides

Two env vars are honored everywhere a key would normally come from a config file:

- `TESTIMPRINT_API_KEY` - overrides whatever's in `~/.testimprint/config.json`.
- `TESTIMPRINT_API_URL` - overrides the configured API base URL.

Both are useful in CI where you don't want a config file on disk.

## API

- `GET /api/workspaces` - list workspaces you belong to
- `POST /api/workspaces` - create
- `PATCH /api/workspaces/:id` - rename (owner only)
- `POST /api/workspaces/switch` - re-mint JWT pinned to a workspace
- `GET /api/workspaces/:id/members` - list members
- `PATCH /api/workspaces/:id/members/:memberId` - update role or custom permissions (owner only)
- `DELETE /api/workspaces/:id/members/:memberId` - remove (owner only)
- `GET /api/workspaces/:id/invitations` - pending invitations (owner only)
- `POST /api/workspaces/:id/invitations` - create a link for one email address (owner only)
- `POST /api/workspaces/:id/invitations/bulk` - review or create up to 100 invitation links (owner session)
- `GET /api/workspaces/:id/invitations/:invitationId/link` - view the current link (owner session)
- `POST /api/workspaces/:id/invitations/:invitationId/regenerate` - replace the link (owner session)
- `DELETE /api/workspaces/:id/invitations/:invitationId` - revoke (owner only)
- `GET /api/workspaces/invitations/:token` - public preview of an invitation
- `POST /api/workspaces/invitations/:token/accept` - accept (auth required, email must match)
- `GET /api/auth/api-keys` - list keys (no secrets)
- `POST /api/auth/api-keys` - generate (returns secret once)
- `DELETE /api/auth/api-keys/:id` - revoke

See [API reference](api-reference) for full schemas.
