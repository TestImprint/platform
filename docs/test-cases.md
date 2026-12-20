# Test cases

Test cases are how you track what your product is *supposed* to do - independent of how (or whether) it's automated. A test case has a title, description, priority, status, optional tags, and an optional linked flow. When the linked flow runs, its result is recorded against the test case automatically; you can also record manual results.

## Creating test cases

Open **Test Cases → New** to create one manually. Fill in:

- **Title** (required, ≤200 chars)
- **Description** - markdown is rendered
- **Status** - `draft`, `active`, `archived`. Only `active` cases count toward [coverage](#coverage).
- **Priority** - `critical`, `high`, `medium`, `low`
- **Tags** - free-form list, useful for filtering

Optionally link a **flow** so its automated runs feed results into this case.

You can also generate a test case from any flow page (**Create test case from flow**). The generated case is `active`, `medium` priority, and inherits the flow's name.

## Steps

Each test case has an ordered list of step instructions, each with:

- **Instruction** - what the tester should do (e.g. "Click the login button")
- **Expected result** - what they should observe (optional)

Steps are useful for manual test cases that don't have an automated flow. For automated cases, the linked flow's steps are the source of truth, and these manual steps are supplementary documentation.

## Recording results

There are two ways a test case gets a result:

### Automatic from a linked flow run

When a flow run finishes, every test case linked to that flow gets a `TestCaseResult` row with:

- `status` = `passed` if the run passed, `failed` otherwise
- `runId` = the run that produced it
- `createdAt` = when the run finished

Healed runs count as passed (the flow ultimately succeeded after the heal).

### Manual recording

From a test case detail page, click **Record result** and pick `passed` or `failed` with optional notes. This is for cases that don't have an automated flow yet, or for results from exploratory testing that aren't worth automating.

## Result history

Each test case shows its 10 most recent results, with status, timestamp, and (for automated results) a link to the originating run. The latest result is also surfaced on the test cases list and in coverage queries.

## Coverage

The coverage view answers a simple question: of your `active` test cases, how many are passing right now?

It buckets test cases into:

- **Passing** - latest result is `passed`
- **Failing** - latest result is `failed`
- **Untested** - no results yet

The coverage header on the test cases list (and the dashboard widget) shows these counts at a glance. Use it as a leading indicator before a release: untested + failing should be near zero.

## Filtering and search

The test cases list supports:

- **Status filter** - show only `draft`, `active`, or `archived` cases
- **Priority filter** - `critical`, `high`, `medium`, `low`
- **Tag filter** - exact-match against any tag
- **Title search** - substring match

Filters compose, so e.g. `status=active priority=critical tag=checkout` narrows to mission-critical checkout tests.

## API

All operations are available through the REST API:

- `GET /api/test-cases` - list (with filter query params)
- `GET /api/test-cases/coverage` - coverage summary
- `POST /api/test-cases` - create
- `POST /api/test-cases/from-flow/:flowId` - create from a flow
- `GET /api/test-cases/:id` - detail with steps + result history
- `PATCH /api/test-cases/:id` - partial update
- `DELETE /api/test-cases/:id`
- `POST /api/test-cases/:id/results` - record manual result
- `POST /api/test-cases/:id/steps` - add a manual step
- `PATCH /api/test-cases/:id/steps/:stepId`, `DELETE /api/test-cases/:id/steps/:stepId`

See [API reference](api-reference) for full schemas.
