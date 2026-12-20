# Change-aware pull request selection

Change-aware selection maps repository paths or modules to flows in a suite. It adds mandatory smoke coverage, explains included/skipped flows, and runs the full suite whenever it cannot safely make a smaller selection.

## Configure rules

Open **Test data & selection → PR selection**, choose a suite, and add a rule with:

- A repository-relative path glob (`src/checkout/**`, `packages/search/*.ts`). `*` matches within a path segment, `?` one character, and a `**` segment matches zero or more directories.
- An optional module label used in selection explanations.
- One or more flows already in that suite.
- **Mandatory smoke** for flows that must run on every PR.

Mandatory smoke rules add coverage on top of mapped changes; they do not by themselves establish that an otherwise unmapped changed path is safe to skip. Paused rules are ignored. If suite membership changes and a rule references a removed flow, selection falls back to the full suite until the mapping is repaired.

Use **Selection preview** with one changed path per line to see the exact reasons and skips. Preview is read-only and never dispatches runs. Read-only members can preview; owners/admins manage rules.

Enable **Use change-aware selection** on the repository/suite mapping in GitHub App settings. Disabled mappings preserve the existing full-suite behavior.

## Safe GitHub file retrieval

The server uses the existing installation token to read PR metadata and paginated changed files. The GitHub App needs Pull requests: read permission; missing permissions safely select the full suite. It includes both new and previous names for renamed files, checks the expected changed-file count, and verifies the commit again after pagination. It never downloads patches or repository source code.

GitHub documents a 3000-file endpoint ceiling. TestImprint bounds its own scan to 1000 files; larger PRs run the full suite. Token failures, API errors, malformed responses, missing pages, count mismatches, commit changes during retrieval, no rules, no reliable changes, and any unmapped path all select the full suite. Mandatory smoke flows always remain included in a reduced selection.

The selection is frozen in each run's `parameters.__testimprint.impactSelection`, including changed paths, selected-flow reasons, skipped-flow reasons, fallback reason, repository, PR number, and commit SHA. Later mapping edits do not change the explanation for an existing run. The normal quality gate still determines whether the selected executions pass.

## API

- `GET /api/impact/rules?suiteId=...` returns `{rules:[...]}`.
- `POST /api/impact/rules` accepts `{suiteId,name,pathPattern,moduleName?,flowIds,mandatorySmoke?,enabled?}`.
- `PATCH /api/impact/rules/:id` replaces a rule using the same input.
- `DELETE /api/impact/rules/:id` removes it.
- `POST /api/impact/preview` accepts `{suiteId,files:[...],complete?:true}` and returns `{mode,selectedFlowIds,changedFiles,reasons,skipped,fallbackReason?}`.

Rule mutations require an owner/admin role and `admin` API key scope. Reads and preview use `read`. Every suite and flow reference is workspace-scoped. GitHub repository mappings additionally require their existing authorized installation/repository binding.

Reference: [GitHub pull request files API](https://docs.github.com/en/rest/pulls/pulls#list-pull-requests-files).
