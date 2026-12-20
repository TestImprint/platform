# Contributing to TestImprint

Start with [local setup](README.md#setup). To reproduce a bug, use a disposable workspace and describe the behavior, expected result, commit and browser. For a larger change, open an issue first so others can help define the behavior. Send security reports [privately](SECURITY.md).

- Dashboard routes live in `src/routes` and components in `src/components`. The API starts in `src/server`. Browser execution lives in `src/lib/runner` and the connector in `src/connector`.
- Keep authorization checks on the server. Test both an allowed request and an attempt from another workspace when adding access to a resource.
- Pair schema changes with a new migration. Keep old migrations intact. Update the [OpenAPI description](docs/openapi.yaml) and the relevant guides when behavior changes.
- Add a focused regression test using synthetic data. Run `npm run check` and any affected [browser tests](test/README.md). Describe how you verified the change in the pull request.
- Omit credentials, generated builds, personal information, real customer data and private service configuration. Review staged files before pushing.

Only submit work you have permission to contribute. Preserve third-party licenses and add attribution where required.

Contributions follow the license of the component you change. The main platform uses AGPL-3.0-only, and each package under `packages/` uses MIT.
