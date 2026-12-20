# Platform Workbench

Open **Operations → Platform Workbench** at `/dashboard/platform`. Five workspaces connect readiness, business state, advanced quality, operational controls and cloud browsers. **Search workspace** or **⌘/Ctrl K** finds scoped flows, runs, cases, requirements, suites, devices, workbench records, documentation and navigation commands.

| Capability | Available behavior | Guide |
| --- | --- | --- |
| Health/recovery | API/database/queue/delivery/target state; scoped expired-claim reconciliation | This page |
| Browser contexts | Named tabs, popup waits and nested iframe execution/recording | [Browser contexts](/docs/browser-contexts) |
| Git definitions | Reviewed manifests, commits, configured-remote push, drift and draft import | [Operations](/docs/platform-ops) |
| Durable webhooks | Leased outbox, backoff, dead letters and replay | [Operations](/docs/platform-ops) |
| Global search | Workspace-scoped entities, docs and keyboard navigation | This page |
| API properties | Contract-derived cases, shrinking and exact frozen reproduction | [Quality Lab](/docs/quality-lab) |
| Database checks | Read-only SQLite/PostgreSQL and eventual state | [Database/realtime](/docs/data-streams) |
| Realtime tests | WebSocket, SSE, four gRPC modes, GraphQL subscriptions | [Database/realtime](/docs/data-streams) |
| Passkeys/biometrics | Virtual authenticators and supported simulator/cloud adapters | [Passkeys](/docs/passkeys) |
| Mutation testing | Configured Pest/Stryker, imports and a bounded fixture engine | [Quality Lab](/docs/quality-lab) |
| Source coverage | LCOV/JaCoCo/Clover imports, thresholds and mappings | [Quality Lab](/docs/quality-lab) |
| Pairwise matrices | Constraints, pair coverage evidence and dataset rows | [Quality Lab](/docs/quality-lab) |
| Automation export | Playwright TS, Java JUnit, Pest browser/API, native Appium TS | [Code generation](/docs/automation-codegen) |
| Localization | Real browser locale, RTL, clipping, literals and format audits | [Quality Lab](/docs/quality-lab) |
| Upgrade/rollback | Ordered configured adapters, verification and phase journals | [Quality Lab](/docs/quality-lab) |
| Security scans | Configured ZAP execution, imports and severity gates | [Quality Lab](/docs/quality-lab) |
| Worker fleet | Process/container adapters, autoscale plans and fair workspace scheduling | [Operations](/docs/platform-ops) |
| Secrets | Versioned encryption, rolling migration, Vault KV v2 references | [Operations](/docs/platform-ops) |
| Backup recovery | Online SQLite backup, integrity/FK restore drills and scheduling | [Operations](/docs/platform-ops) |
| Synthetics | Connector-backed regional suites, SLO windows, maintenance/incidents | [Operations](/docs/platform-ops) |
| BrowserStack | Encrypted settings, catalog/plan checks, targets, Local and session evidence | [Browser cloud](/docs/browser-cloud) |

## Health and recovery

![Platform Workbench health console with workflow tabs, healthy demo checks, database status and scoped recovery controls](/docs/images/platform-health.png "Demo workspace captured 2026-11-18. 1 choose a workspace tool; 2 review overall health; 3 inspect database readiness; 4 reconcile expired claims when needed. Optional adapters are shown as configured or unavailable; no recovery action was invoked for this image.")


Checks report configured state. Optional Redis and unavailable external adapters remain visibly optional/unavailable. Owners/admins reconcile expired run claims, data-check leases and device leases in the current workspace. Active claims and devices requiring inspection retain their safeguards. HTTP readiness does not establish paid-provider availability.

API endpoints: `/api/platform-workbench/health`, `/search`, `/recover`. Health/search are read operations; recovery requires workspace administration. API keys additionally require the matching read/admin scope. Documentation search indexes titles and each guide's first 4 KiB; entity results never cross workspaces.

## Deployment and validation

External connections/engines execute after operator configuration. Configure and verify BrowserStack credentials and Local availability before selecting a cloud target. No live provider account is bundled.

The control plane remains one SQLite database on one host. Fleet processes are separate execution processes; containers additionally require configured Docker and an image. Review operations guidance before exposing runners or allowing private targets. External quality projects/scan targets require workspace-scoped operator allowlists. Upgrade and security targets must be authorized test systems.

Tests use isolated databases and owned fixtures: actual browsers, SQLite/PostgreSQL read-only behavior, Pest mutations, standalone ZAP, Git push, webhook retries, backup/restore, process-fleet execution, private-connector synthetic completion, generated project/runtime protocols, and desktop/mobile production UI. BrowserStack REST behavior uses provider fixtures plus a real local Playwright connection. Live cloud and physical hardware require configured accounts/devices.
