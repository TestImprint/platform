# GitHub Checks

Run TestImprint suites on pull requests and see a quality gate on the commit, with a link to the full replay. Install the GitHub App for automatic dispatch, or use a CI workflow to wait for a TestImprint quality verdict.

## Automatic checks with the GitHub App

### Configure your self-hosted server

Register a GitHub App with **Checks: read and write**, **Pull requests: read**, and **Metadata: read** repository permissions. Subscribe to **Pull request** events. Set these URLs using your public TestImprint origin:

- Setup URL: `https://qa.example.com/api/github-app/setup`
- User authorization callback URL: `https://qa.example.com/api/github-app/callback`
- Webhook URL: `https://qa.example.com/api/github-app/webhook`

Set `PUBLIC_APP_URL` and `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_APP_PRIVATE_KEY`, and `GITHUB_APP_WEBHOOK_SECRET` in the server environment. Use the same webhook secret in GitHub. The private key may contain real PEM newlines or escaped `\n` characters. Keep secrets out of source control.

The installation flow signs a ten-minute setup state, binds it to the signed-in workspace administrator, then uses GitHub user authorization with PKCE to verify that the installer can access the installation. A spoofed `installation_id` cannot attach an unrelated installation. Connection metadata is encrypted with `ENVIRONMENT_SECRET_KEY`; short-lived installation tokens are requested when checks are delivered.

### Connect a repository

1. Open **Settings → Integrations → GitHub App** as a workspace owner or admin.
2. Select **Install GitHub App**, choose repositories in GitHub, and authorize your account.
3. Add a repository mapping, choose a suite and browser, and enter the HTTPS preview URL template. For example, `https://preview-{pr}.example.com` uses the pull request number; `{sha}` expands to the head commit SHA.
4. Save mappings. Open, reopen, update, or mark a pull request ready for review to dispatch the suite.

Each flow/matrix row gets a queued Check before execution begins. Checks remain in progress while retries or required visual reviews are outstanding, then complete using the quality verdict, including accessibility and performance policies. Add the resulting stable check names to your branch protection rules if they should block merging.

Preview targets must resolve to public network addresses, use HTTPS on port 443, and contain no URL credentials or fragments. Draft and fork pull requests are skipped. Automatic runs use the configured preview URL instead of a saved environment URL, so saved environment secrets are not automatically injected into previews. Existing suite fragments, datasets, retries, and quality policies still apply. A mapping is limited to twenty runs per dispatch.

Webhook signatures are checked against the raw body before parsing. Delivery IDs are recorded durably; replaying a delivery never creates another set of runs, including after a partial failure. Failed dispatches are recorded in `GithubWebhookDelivery`; partial check setup errors also appear in the integration delivery log. Resolve the error and run the suite manually or trigger a new pull request event. If dispatch stops during check preparation, the health tick recovers deliveries with no progress for five minutes: held runs fail closed, orphan queued Checks are found by their external run ID and completed as failures, and work already dispatched continues. Recovery processes at most twenty held runs per tick and retries remote completion failures on later ticks. No GitHub resources are created until an administrator configures and connects the App.

Installation access is rechecked when saving mappings. To refresh the authorized repository list after changing installation access, connect the App again and disconnect the old TestImprint connection. **Pause** stops automatic dispatch and completion updates; **Disconnect** removes the local connection. Uninstalling the App in GitHub revokes its tokens.

See GitHub's [setup URL security guidance](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/about-the-setup-url), [installation token documentation](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app), and [Checks API](https://docs.github.com/en/rest/checks/runs).

## CI workflow integration

## How it works

1. Your CI workflow calls TestImprint with a workspace API key and waits for its quality verdict. The workflow's own GitHub status can block merging.
2. Your CI workflow calls TestImprint's API with the commit SHA and runs the flow.
3. When the run finishes, TestImprint posts a Check Run to GitHub against that SHA. The Check shows pass/fail, a summary (env, browser, duration, failure detail), and a button that opens the full replay on TestImprint.

```
PR opened → Action calls TestImprint → flow runs → Check appears on commit
```

## Set up the integration

### 1. Choose how to publish checks

Use the GitHub App connection for automatic Check Runs with refreshed installation tokens. GitHub's Check Run write endpoints require GitHub App authentication; a personal access token is not a substitute. A CI workflow can also enforce TestImprint's gate using its own job status without a separate Check Run integration.

### 2. Add the integration in TestImprint

1. Open **Settings → Integrations** in your workspace.
2. For advanced integrations that manage their own GitHub App tokens, **Add integration → GitHub Checks** retains the manual token adapter.
3. Fill in:
   - **Name**: anything memorable (e.g. *acme-frontend checks*).
   - **GitHub App access token**: an App user or installation token authorized for Checks write on the repository. This adapter does not refresh tokens; use the App connection for managed token rotation.
   - **Default repository**: `owner/name` for the repo you want checks on.
   - **Events**: subscribe to `run.completed`. (Subscribing to `run.failed` too is harmless — TestImprint de-duplicates.)
4. Save. The token is stored encrypted; the form will only show a masked preview after creation.

### 3. Create a TestImprint API key

Settings → API keys → Create. Save the `qvk_...` token as a GitHub Actions secret called `TESTIMPRINT_TOKEN`.

## Example GitHub Actions workflow

Drop this in `.github/workflows/testimprint.yml`. It triggers on every PR, runs the named flow against staging, and lets the Check Run surface the result.

```yaml
name: TestImprint QA gate

on:
  pull_request:
    branches: [main]

jobs:
  testimprint:
    runs-on: ubuntu-latest
    steps:
      - name: Trigger TestImprint flow
        env:
          TESTIMPRINT_TOKEN: ${{ secrets.TESTIMPRINT_TOKEN }}
          # Replace with the flow id you want to gate on. Find it in the URL
          # of the flow detail page: /dashboard/flows/<id>
          FLOW_ID: flw_replace_me
          # Optional: an Environment id if you want to run against a saved
          # environment instead of an ad-hoc URL.
          ENV_ID: env_replace_me
        run: |
          curl -fsS -X POST "https://qa.example.com/api/flows/$FLOW_ID/run" \
            -H "Authorization: Bearer $TESTIMPRINT_TOKEN" \
            -H "Content-Type: application/json" \
            -d "$(jq -n \
                  --arg sha "$GITHUB_SHA" \
                  --arg repo "$GITHUB_REPOSITORY" \
                  --arg env "$ENV_ID" \
                  '{ commitSha: $sha, repoSlug: $repo, environmentId: $env }')"
```

That's it. The Action exits as soon as TestImprint accepts the run; the Check Run appears on the commit asynchronously when the run finishes (typically 30s to a few minutes later, depending on flow length).

### Blocking the merge until the run finishes

If you want the PR's `checks` status to actually block merge, the Action needs to wait for the run to finish before exiting. Two options:

**Option A — poll the run status:**

```yaml
      - name: Trigger and wait
        env:
          TESTIMPRINT_TOKEN: ${{ secrets.TESTIMPRINT_TOKEN }}
          FLOW_ID: flw_replace_me
        run: |
          run_id=$(curl -fsS -X POST "https://qa.example.com/api/flows/$FLOW_ID/run" \
            -H "Authorization: Bearer $TESTIMPRINT_TOKEN" \
            -H "Content-Type: application/json" \
            -d "{\"commitSha\":\"$GITHUB_SHA\",\"repoSlug\":\"$GITHUB_REPOSITORY\"}" | jq -r .id)

          echo "Run started: $run_id"
          for i in $(seq 1 60); do
            sleep 10
            status=$(curl -fsS "https://qa.example.com/api/runs/$run_id" \
              -H "Authorization: Bearer $TESTIMPRINT_TOKEN" | jq -r .status)
            echo "Status: $status"
            case "$status" in
              passed) exit 0 ;;
              failed|error) exit 1 ;;
            esac
          done
          echo "Timed out waiting for TestImprint run"
          exit 1
```

**Option B — use the `@testimprint-dev/cli` package** when your workflow job's own status is the required check. The CLI waits for the quality verdict and sets the exit code.

```yaml
      - run: npx -y --package @testimprint-dev/cli testimprint flows run "$FLOW_ID" --env staging --wait
        env:
          TESTIMPRINT_API_KEY: ${{ secrets.TESTIMPRINT_TOKEN }}
          TESTIMPRINT_API_URL: https://qa.example.com
          FLOW_ID: flw_replace_me
```

With Option A and a configured integration, the pull request shows both the workflow job's status and the separate Check Run from TestImprint. Use Option A to send a commit SHA and repository for that separate Check Run.

## What the Check Run looks like

| Field | Source |
|---|---|
| **Title** | Quality gate passed, failed, or pending for the flow |
| **Conclusion** | Uses the retry-aware quality verdict: `success` for passed, `failure` for failed; required review or retry keeps the Check in progress |
| **Summary** | Status, environment, browser, duration, target URL, plus failure detail (failing step, selector, error) when applicable |
| **Details URL** | Deep link to the run detail page on TestImprint — full replay, AI failure analysis, healing suggestions |

## Per-run repo override

The `repoSlug` you pass at run time *overrides* the integration's `defaultRepo`. This is useful when the same workspace gates multiple repos with one token — set the token's repository access to cover all of them and let the workflow pass the right repo each time.

## Troubleshooting

**The Check Run never appears on my PR.**
Look at Settings → Integrations → your GitHub integration → Recent deliveries. The most common failures:

- `HTTP 404` — the token doesn't have access to the repo, or the `repoSlug` is wrong.
- `HTTP 422` — the commit SHA you passed doesn't exist on GitHub yet (e.g. the workflow ran before the commit was pushed). Make sure the workflow runs *after* the push.
- `skipped: …` — the run finished before any commit metadata was attached. Confirm your CI is sending `commitSha` and `repoSlug` in the request body.

**The Check Run stays in progress.**
Open the run details and inspect its quality verdict. Execution, retries, quality finalization, and required visual approval keep the gate pending. Approving or rejecting the visual review updates the same Check.

**I want different repos per flow.**
Either (a) create one GitHub integration per repo, or (b) keep one integration and pass `repoSlug` per run. The installation token must have `checks:write` on every repo you target.

Existing manual token integrations remain supported. New connections should use the App flow above for installation, automatic token refresh, and webhook-driven dispatch.
