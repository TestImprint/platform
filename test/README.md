# Testing TestImprint

Run commands from the repository root after [setup](../README.md#setup). Run `npm run` for the full list of suites.

| Goal | Command | Requirements |
| --- | --- | --- |
| Run the main regression suites | `npm test` | Installed workspaces and a generated Prisma client |
| Check the whole application | `npm run check` | Builds workspaces, checks types and lint, tests cleanup and regressions, then builds the dashboard |
| Check dashboard workflows | `npm run test:ui` | Run `npm run build` first. The harness starts a disposable server and database |
| Check project assignment and isolation | `npm run test:projects` | Exercises permissions, stale previews, batch rollback and audit history in a disposable database |
| Check the project directory | `npm run test:ui:projects` | Build first. Uses Chromium to check navigation, mobile layout, themes, and assigning 838 test cases |
| Check qualification evidence | `npm run test:qualification` | Exercises synthetic controls and two builds in a disposable database. Requires no release session |
| Check self-hosting | `SELF_HOST_TEST_PORT=3001 npm run test:self-host` | Use a fresh disposable Compose instance on localhost. Creates a test account and verifies a new session with outside requests blocked. |
| Check documentation | `npm run test:docs` | Verifies the public guide catalog, links and images |
| Check cache cleanup | `npm run test:clean` | Exercises a disposable directory, including a linked parent and files that must survive |

Browser UI tests use Playwright Chromium. Install the matching browser with `npx playwright install chromium`. The [live integration commands](../README.md#integration-tests) need a running development server and can create records. Use a test instance.

## Where to add tests

- Put runnable suites in this directory. Register new commands in [package.json](../package.json).
- Put shared setup, provider stubs and input files in [fixtures/](fixtures/). Server preload paths such as `./test/fixtures/providers-fixture.mjs` are relative to the repository root.
- Put checks that share the authenticated browser, server and database from [workflow-ui.mjs](workflow-ui.mjs) in [workflow/](workflow/). Import and call the check from the harness.

## Screenshots

Suites with persistent screenshot output use `build/screenshots/<suite>/`. Set `UI_SCREENSHOT_DIR` to choose an exact directory or enable screenshots for suites that only capture on request. The [screenshot helper](fixtures/screenshots.mjs) creates the directory. Keep review images separate from [published documentation images](../scripts/docs/README.md).
