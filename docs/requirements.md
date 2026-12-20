# Requirements coverage

Use **Requirements** to connect acceptance criteria to reviewed test definitions and release evidence.

## Define and link

Create a requirement with a stable workspace key such as `CHECKOUT-01`, a title, and an optional acceptance description. Choose a release to limit coverage to its plans, or leave the requirement across test plans.

Open **Inspect coverage**, select the test cases that verify the requirement, and choose **Link reviewed test cases**. The link freezes each case's definition hash and revision. A title match or a generic external issue ID does not establish coverage.

Each linked case must pass against the reviewed definition. Requirements with multiple linked cases require all of them to pass.

## Understand the coverage matrix

| Signal | Meaning |
|---|---|
| Uncovered | No test cases are linked |
| Untested | A reviewed case has no qualifying execution or still needs work/review |
| Failed | At least one reviewed case has a failed or blocked verdict |
| Stale | A linked case or its flow changed, or the source was deleted |
| Passed | Every linked case has current passing evidence in the requirement's scope |

Release-specific requirements read evidence only from that release's non-archived test plans. A passing result from another release or an unrelated case-level result cannot satisfy them. If several plans execute the same reviewed case, the newest execution evidence determines that case's requirement signal; changing an assignee does not manufacture a newer execution.

Inspect coverage to follow each reviewed case to its plan, current run verdict, device cohort, and linked ClickUp task or Jira, Linear, or GitHub issue. Retry failures remain linked even when a later attempt passes. Remote status provides context. Release readiness still uses verified quality evidence.

For automated cases, the complete current suite batch is evaluated using the same quality verdict as CI. Required pending reviews, quarantined results, and failing matrix rows cannot count as a verified pass.

## Review a change

When a source definition changes, inspect the source case and its linked flow, then select **Review latest definition**. This updates the requirement's accepted case revision. It does not change existing plan snapshots or promote earlier execution evidence.

Accept the latest definition in the relevant test plan, rerun the case, and save its new evidence. Coverage returns to passed when the reviewed revision and execution revision match and all required results pass.

Archived requirements remain visible but do not block release approval. Released and archived releases lock changes to their requirement scope; an owner or admin must reopen the release before that scope is edited.

## API

| Endpoint | Purpose |
|---|---|
| `GET/POST /api/requirements` | List coverage or create a requirement |
| `GET/PATCH/DELETE /api/requirements/:id` | Read or manage a requirement |
| `POST /api/requirements/:id/cases` | Link reviewed case revisions |
| `POST /api/requirements/:id/cases/:linkId/refresh` | Review and accept a changed source definition |
| `DELETE /api/requirements/:id/cases/:linkId` | Remove a coverage link |

Use `?releaseId=<id>` when listing requirements or test plans to inspect a release scope. Every read and mutation is workspace-scoped. Editors can manage requirements; viewers can inspect their coverage. Requirement list responses contain up to 200 entries ordered by key.
