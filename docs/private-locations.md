# Private locations

A **private location** lets TestImprint runs execute inside your network instead of on TestImprint's cloud runners. Use them when:

- The app under test isn't reachable from the public internet (staging behind a VPN, internal tools, etc.).
- You need to test against a database or service that requires firewall rules.
- You want test execution to happen on infrastructure you manage.

A private location is just a registered name in your workspace. You then run a small **connector agent** somewhere inside your network. The agent polls TestImprint for jobs, runs them locally with Playwright, and posts results back.

Private execution still uploads run results and supported artifacts to the TestImprint deployment. Choose an appropriate deployment and evidence-retention policy for your data requirements; a private connector alone does not keep all evidence inside its network.

## How it works

```
┌─────────────────────┐                   ┌─────────────────────┐
│  TestImprint (cloud) │  ◄─── HTTPS ────  │  Connector agent    │
│                     │                   │  (your VPC)         │
│  - Run dispatch     │                   │  - Polls for jobs   │
│  - Job queue        │                   │  - Runs Playwright  │
│  - Results storage  │  ──── HTTPS ───►  │  - Posts results    │
└─────────────────────┘                   └─────────────────────┘
                                                      │
                                                      ▼
                                          ┌─────────────────────┐
                                          │  Your app under     │
                                          │  test (internal)    │
                                          └─────────────────────┘
```

All traffic is initiated by the agent (outbound HTTPS to TestImprint). You don't need to expose any inbound ports. The agent authenticates with an opaque token that's specific to the location.

## Creating a location

In **Settings → Locations** click **New location**. Give it a name (e.g. `eu-west-staging`).

TestImprint returns an **enrollment token** (`qvloc_enroll_...`) - copy it, you'll only see it once.

The location starts in `offline` status. When the agent successfully enrolls and starts polling, it flips to `online`.

## Running the connector agent

The connector agent lives at `src/connector/agent.ts` (run from the repo or distribute as a binary). To enroll a fresh agent:

```bash
# First-time setup: exchange the enrollment token for a long-lived connector token
TESTIMPRINT_CONNECTOR_API_URL=https://qa.example.com \
TESTIMPRINT_CONNECTOR_LOCATION_ID=cmoiqxxx... \
TESTIMPRINT_CONNECTOR_ENROLLMENT_TOKEN=qvloc_enroll_... \
TESTIMPRINT_CONNECTOR_NAME="$(hostname)" \
npm run connector:agent
```

The agent enrolls, saves a connector token to `.testimprint-connector-token` in its working directory, and begins polling for jobs every ~3 seconds. Set `TESTIMPRINT_CONNECTOR_TOKEN_FILE` to use another path.

On subsequent starts you only need:

```bash
TESTIMPRINT_CONNECTOR_API_URL=https://qa.example.com \
TESTIMPRINT_CONNECTOR_LOCATION_ID=cmoiqxxx... \
npm run connector:agent
```

The token is persisted between runs.

### Heartbeat

Even with no jobs, the agent sends a heartbeat every cycle so the location's `lastSeenAt` and `status` stay current. A location that hasn't heartbeated recently is shown as "stale" in the UI.

### Job loop

The agent's loop:

1. **Claim** - POST `/api/connectors/jobs/claim`. Gets the next pending run for this location, atomically marking it `running`. If nothing is pending, returns `{job: null}`.
2. **Execute** - launches Playwright with the job's flow steps and target URL.
3. **Complete** - POST `/api/connectors/jobs/:runId/complete` with the run status, duration, and step results.

If multiple agents are registered against the same location, the claim is atomic - no run can be claimed twice.

## Dispatching to a private location

In the Run flow modal (or schedule modal), pick the location from the **Runner** dropdown. The run is created with `executionMode = "private"` and a `privateLocationId`. The connector picks it up on its next poll.

You can also dispatch from the CLI:

```bash
testimprint flows run <flowId> --env staging --location <locationId> --wait
```

## Token rotation

If a connector token leaks, regenerate the enrollment token from the location settings (**Rotate enrollment token**). The existing connector tokens are *not* invalidated automatically (so existing agents keep working) - to fully kick a compromised agent, also delete and recreate the location, or implement token rotation in your operational playbook.

## Operational notes

- **One agent per location** is recommended. Multiple agents sharing a location work for redundancy but make execution non-deterministic ("which agent will pick this up?"). For sharding, register distinct locations.
- **Agent stays running** - typically as a long-lived service (systemd, Docker, k8s deployment). It's stateful (the connector token), but the state is small and easy to back up.
- **Outbound HTTPS only** - no inbound firewall changes required. The agent only talks to your TestImprint instance.
- **Browser binaries** - the agent uses Playwright's bundled Chromium. Make sure the host has the dependencies Playwright needs (see Playwright docs for the `--with-deps` install).

## API

- `GET /api/locations`, `POST /api/locations` (returns enrollment token once)
- `PATCH /api/locations/:id` (rename, activate/deactivate)
- `POST /api/locations/:id/rotate-enrollment-token`

Connector endpoints (used by agents, not browsers):

- `POST /api/connectors/enroll` - exchange enrollment token for connector token
- `POST /api/connectors/heartbeat` - keep-alive
- `POST /api/connectors/jobs/claim` - claim next pending run
- `POST /api/connectors/jobs/:runId/complete` - submit results

See [API reference](api-reference) for full schemas.
