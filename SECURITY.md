# Security

## Reporting a concern

Email [support@testimprint.com](mailto:support@testimprint.com) privately with the version or commit, affected component, impact and minimal reproduction using synthetic data. Allow time to investigate before public disclosure. Leave credentials, personal information, production exports and private run evidence out of reports and GitHub issues.

## Running an instance

- Use a current Docker release. Keep the default loopback binding. The self-hosted signup endpoint is open to anyone who can reach it. Restrict the entire site, including API and WebSocket routes, to trusted users. Use HTTPS and set `PUBLIC_APP_URL` to the exact external origin when configuring a gateway.
- Tests may make network requests, run browser flows and store sensitive data. Run workers on isolated machines with only the permissions and network reach they need. Avoid running code from untrusted users on your internal network. Never mount the Docker socket into the application.
- Generate separate keys for each deployment. Keep credentials out of source control and protect backups. The `app-secrets` volume contains the signing and encryption keys for an automatically configured instance.
- Review integrations before connecting them. AI providers, webhooks, email, storage, remote browsers and private connectors can exchange data with other systems. Use dedicated accounts and short-lived, scoped credentials where available.
- Read [authentication and API key handling](docs/security.md) and [backup and restore](docs/operations.md) before an upgrade. This repository is a preview and has no guaranteed support window.
