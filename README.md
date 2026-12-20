# TestImprint

Plan manual tests, run browser and API checks, and see which failures still block a release. TestImprint brings test cases, automation, CI reports and the evidence from each run into one workspace.

[Self-host with Docker](#quick-start) · [Explore the product](https://testimprint.com/features) · [Request Cloud access](https://testimprint.com/) · [Read the guide](docs/getting-started.md)

[![TestImprint dashboard showing sample runs and release activity in light mode](https://testimprint.com/assets/tour-v1/dashboard-light-desktop.webp)](https://testimprint.com/features)

Use the [Security dashboard](docs/quality-lab.md#security-dashboard) to assess recorded HTTP responses, import existing Nessus, SARIF or npm audit reports, compare findings and assign defects. The source scanner produces SARIF for CI. Self-hosted installations can run bounded scans of approved hosts and ports, plus separately configured [baseline and active ZAP web scans](docs/quality-lab.md#zap-web-application-scans) against authorized targets. Active scans send attack payloads and require an isolated staging environment. You can also [require a passing report for a release](docs/releases.md#require-security-evidence).

## Choose where it runs

| | Self-hosted | TestImprint Cloud |
| --- | --- | --- |
| Getting started | Build from this repository | [Request a private beta invitation](https://testimprint.com/) |
| Cost | No license or seat fees. You pay for infrastructure and any external services you choose. | Free during private beta. [Planned Cloud pricing](https://testimprint.com/#pricing) applies only to managed workspaces. |
| Operations | You manage upgrades, backups, access and storage | TestImprint operates the hosted app and database |
| Browser tests | Use the included local workers or a private connector | Run on a private connector you control during the beta |

Self-hosting works without a TestImprint Cloud account, email delivery service or AI key. Configure optional integrations only when you want to send data to them.

## Quick start

Install Git, Docker Engine or Docker Desktop, and Docker Compose 2.24 or newer. Use a trusted machine with enough disk space for the browser image. The first build downloads dependencies and Playwright browsers.

```sh
git clone https://github.com/TestImprint/platform.git
cd platform
docker compose up -d --build --wait
```

Open [localhost:3001/signup](http://localhost:3001/signup) and create a local account. Use `localhost` so your browser accepts the secure session cookie. Open **Help and preferences → Take a tour** to explore the dashboard. For a first project, add a case to the [case library](docs/case-library.md) or [import a JUnit report](docs/junit-reporting.md).

- To change ports, put `APP_PORT=3002` in a local `.env` before starting. Then open `http://localhost:3002/signup`.
- Check `docker compose ps` and `docker compose logs --tail=80 app` if startup fails. [Readiness](http://localhost:3001/readyz) checks the database and job queue.
- Stop with `docker compose down`. Start again with `docker compose up -d --wait`. Adding `-v` deletes the persistent volumes, including the database and generated keys.

**Keep the default install private.** The port binds to loopback. Anyone who can reach this instance can register and run tests. Before sharing, put it behind HTTPS and an access gateway for trusted users. Isolate workers from sensitive networks. Review the [security policy](SECURITY.md) and [operator guide](docs/operations.md) before using real data.

## What you can do

- [Plan a release](docs/releases.md) with cases, suites, requirements, owners and linked defects.
- [Build browser flows](docs/flows.md), combine them with [API checks](docs/api-testing.md), and review screenshots and snapshots when a step fails.
- [Import results from CI](docs/junit-reporting.md) and see first attempts alongside retries. Try the [checkout example](https://github.com/TestImprint/examples) or the [GitHub Action](https://github.com/TestImprint/actions).
- [Bring in existing test cases](docs/test-case-import.md). The separate [migration preview](https://github.com/TestImprint/migrate) lets you inspect a Qase export locally before importing.
- [Run inside a private network](docs/private-locations.md) with the included connector agent.
- [Draft cases with AI](docs/ai-studio.md) using a configured provider, then review the suggestions before applying them.

This repository includes the dashboard, API, Playwright runner, connector, Prisma migrations and test suites. The desktop recorder and browser extension are separate products. Neither is needed for setup.

## Backups and upgrades

Compose stores SQLite, screenshots, snapshots, mobile apps, Git definitions and generated keys in named volumes. Keep your project name stable so Compose finds the same volumes. The first boot creates two independent keys unless you set both in `.env`. Losing the encryption key can make saved credentials unreadable.

[Back up and rehearse a restore](docs/operations.md#back-up-the-bundled-local-volumes) before upgrading. Record the revision with `git rev-parse HEAD`. Check out your reviewed update and run `docker compose up -d --build --wait`. Database migrations run at startup. For rollback, restore the matching data and keys with the previous code revision.

## Setup

For local development, use Node.js 22.23 or a compatible current Node 22 release with npm. Run from the repository root in a fresh clone. The commands below create a private `.env` and preserve an existing file by failing if it already exists.

```sh
npm ci
node scripts/init-dev.mjs
npm run db:generate
npm run db:migrate
npm run build --workspaces --if-present
npx playwright install chromium
npm run dev
```

Use [localhost:5173/signup](http://localhost:5173/signup). Vite forwards API calls to port 3001. Stop the Compose app first if it is using the same port. On Linux, use `npx playwright install --with-deps chromium` if browser libraries are missing. Use a separate checkout for development so the development `.env` cannot replace the keys of an existing Compose instance.

## Integration tests

Run `npm run check` for workspace builds, type checks, lint, application tests and the production build. `npm run test:runtime` starts an isolated database and server for a browser run. See the [test guide](test/README.md) before running integration commands against a development workspace.

For published JavaScript tools use [@testimprint-dev/cli, @testimprint-dev/sdk and testimprint-playwright](https://github.com/TestImprint/testimprint-javascript). Names beginning with `@testimprint/` here refer to local workspaces only.

[Contributing](CONTRIBUTING.md) · [Report a security concern](SECURITY.md) · [Third-party notices](THIRD_PARTY_NOTICES.md)

## License

Copyright © 2026 TestImprint contributors. The platform is licensed under the [GNU Affero General Public License version 3 only](LICENSE) (AGPL-3.0-only). You may run it commercially. If users interact remotely with your modified version, offer those users its corresponding source at no charge as described in section 13.

The packages in [packages/cli](packages/cli/LICENSE), [packages/sdk](packages/sdk/LICENSE) and [packages/testimprint-playwright](packages/testimprint-playwright/LICENSE) retain their MIT licenses. Third-party components retain their own terms.

The sign-in page and the dashboard Help menu link to the source. When deploying a modified version, set `VITE_TESTIMPRINT_SOURCE_URL` before building to a public HTTPS URL for your exact source tree or archive. Include the corresponding build and installation files. Keep credentials out of the URL and source.
