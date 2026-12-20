# Security

This page covers how TestImprint authenticates you, signs outbound traffic, and stores secrets.

## Authentication

Two mechanisms, depending on the client:

### Cookie + JWT (browsers)

Browser sessions use an HTTP-only `session` cookie containing a JWT signed with `AUTH_SECRET`. The JWT carries:

- `sub` - user id
- `wsid` - currently active workspace id
- `iat` / `exp` - issued at / expires (30 days)

Cookies are set with `SameSite=Lax`, `Secure` in production, and `HttpOnly` (no JS access). The JWT is validated on every request via the `requireAuth` middleware, which then resolves the active workspace and role for downstream handlers.

When you switch workspaces in the UI, the JWT is re-minted with a new `wsid`. The page then reloads so all queries scope correctly.

### Bearer API key (CLI / CI / custom clients)

Non-browser clients authenticate with `Authorization: Bearer qvk_...`. Keys:

- Are workspace-scoped (pinned to the workspace they were minted in)
- Carry explicit `read`, `write`, `run`, and/or `admin` scopes (`*` is the legacy full-access scope)
- Are hashed at rest (only the prefix `qvk_xxxxxxxx` is stored unhashed for display)
- Are shown to the user **exactly once** on creation
- Track `lastUsedAt` for visibility

The same `requireAuth` middleware handles both auth modes - endpoints don't need to care which one was used.

### Connector tokens (private locations)

Connector agents authenticate with a separate opaque token (`qvloc_conn_...`) issued in exchange for a short-lived enrollment token. They have a narrow scope: the `requireConnector` middleware only authorizes the `/api/connectors/...` endpoints. Connector tokens cannot access flows, runs, or any other workspace resource.

## Browser content policy

Production HTML responses send an enforced Content Security Policy. Application scripts must load from the app origin; inline scripts and scripts from external hosts are blocked. The API playground serves its pinned Swagger UI files from the app origin. Captured DOM previews use a separate opaque sandbox and a stricter policy that forbids scripts and network requests.

The policy permits inline styles for the application UI and Google Fonts stylesheets and font files. It permits the app's own WebSocket origin for browser recording. A browser extension, proxy, or custom page that injects scripts or loads resources from other origins may need its own integration review. The policy limits the impact of an injection; it does not replace escaping, permissions, or testing the deployed app.

## Webhook signatures

Generic webhook integrations include `X-TestImprint-Signature: sha256=<hex>` on every delivery. The signature is HMAC-SHA256 over the **raw request body** using the integration's secret.

The integration secret (`qvi_...`) is shown once at creation. Treat it like a password.

To verify in your receiver, recompute and compare in constant time. Example in Node.js:

```js
import { createHmac, timingSafeEqual } from "node:crypto";

function verify(rawBody, signatureHeader, secret) {
  if (!signatureHeader?.startsWith("sha256=")) return false;
  const expected = "sha256=" + createHmac("sha256", secret)
    .update(rawBody)
    .digest("hex");
  if (signatureHeader.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(signatureHeader), Buffer.from(expected));
}
```

Slack, Discord, and PagerDuty integrations don't require signature verification (those services have their own auth model). Email is delivered via Resend. The signature header is still emitted for them for consistency, just unused.

## Environment-variable secrets

Variables marked **secret** in an [Environment](environments) are encrypted at rest with AES-256-GCM:

- The encryption key is derived from `ENVIRONMENT_SECRET_KEY` (`SHA-256(passphrase)`).
- Each value uses a fresh 96-bit IV.
- The 128-bit auth tag is verified on decryption - tampered ciphertext fails to decrypt.

Secret values are:

- Returned as `null` from the list endpoint (with `preview: "••••••••"`).
- Decrypted only on the owner-only `/reveal` endpoint.
- **Masked in run output** - step error messages and webhook response bodies pass through `maskSecrets` before being persisted, replacing any literal occurrence of the secret value with `***`. (Masking only triggers for values ≥3 characters to avoid mangling common short strings.)
- Stripped from AI analysis prompts before being sent to the model.

New ciphertext uses an authenticated `qv2:<key-id>:<payload>` envelope. Legacy values remain readable with `ENVIRONMENT_SECRET_KEY`. To roll keys, add a long random key to `ENVIRONMENT_SECRET_KEYRING`, select it with `ENVIRONMENT_SECRET_KEY_ID`, then use the bounded workspace rotation action in Platform operations. Keep previous key material until all stored values have migrated and every backup encrypted with that key has expired. Missing or tampered key versions fail closed. Vault KV v2 references can be resolved while freezing environments; the resolved run context remains encrypted. See [Secret lifecycle and rotation](./platform-ops.md#secret-key-versions-and-vault).

In production, set `ENVIRONMENT_SECRET_KEY` to a long random value:

```bash
ENVIRONMENT_SECRET_KEY=$(openssl rand -hex 32)
```

The dev fallback (`testimprint-dev-environment-secret-change-me`) is fine for local development but must never reach production.

## Sensitive data in step recordings

When you record a flow with the Chrome extension, the extension flags inputs marked as sensitive (password fields, fields with `autocomplete="current-password"`, and `data-sensitive` attributes you've added) and replaces the captured value with placeholder text. The actual password is never sent to TestImprint.

For other inputs that may contain test PII (emails, names, phone numbers), the recommended pattern is:

1. Don't bake real values into the recording - record against test accounts or placeholder data.
2. Use `{{VAR_NAME}}` references in step values and store the actual values as environment variables, marked secret if needed.

This keeps the flow's `steps` JSON safe to share or version, and centralizes credential management in one place.

## Share links

Run share links (`/share/runs/<token>`) are public - anyone with the link can view the run's status, steps, screenshots, and timings. Designed for handing a failing run to a developer or stakeholder without giving them workspace access.

Share links **do not** include:

- Environment variables (secret or otherwise)
- API keys or workspace credentials
- DOM snapshots or page sources beyond what's already in the failure screenshot

Tokens are signed with a server-side secret. Revoking a link invalidates it server-side immediately - no caching.

## Connector traffic

The connector agent makes outbound HTTPS requests only. No inbound ports are required on your network. The agent authenticates with its connector token on every request.

We strongly recommend running the connector inside the same private network as your app under test. The browser the agent launches needs to reach your app - that traffic stays inside your network. Only the *results* (status, screenshots, timings) leave the network back to TestImprint.

## Permissions model

An owner can [transfer ownership](workspaces#transfer-ownership) to an existing admin who accepts within 24 hours. A separately configured super admin can recover ownership for an existing admin with a recorded reason. Super admins cannot use recovery on a workspace they own or appoint themselves. Recovery defaults to disabled. Neither API keys nor desktop tokens can authorize these actions.

A [workspace membership](workspaces#custom-permissions) grants read access and a base role. The owner can allow or deny specific actions for a member. Editors can author tests and run them by default. Admins also manage quality, integrations and operations. Viewers start with read access only. Workspace ownership, membership management, audit history, secret disclosure, SSO and API keys remain reserved for owners.

Each API request uses the current membership. A workspace API key must also satisfy its own scopes and cannot switch workspaces, mint user sessions or issue new keys. The owner can review member access changes in the audit log.

## Reporting a vulnerability

Please email security disclosures privately. Do not file public issues for security problems.
