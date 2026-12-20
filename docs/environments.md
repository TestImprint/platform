# Environments

An **environment** is a named bundle of a base URL plus variables. It lets you run the same flow against `staging`, `production`, `dev`, or any other deployment target without re-recording. Environments are workspace-scoped and only owners can create or modify them.

## Why environments

Without environments, every run needs an explicit target URL, and any per-environment data (test user emails, passwords, API keys, feature flags) has to live in the flow itself or be provided ad-hoc. That breaks badly when:

- You re-record against staging and the flow's URL hard-codes `staging.example.com`. Run it against prod and it still hits staging.
- You hard-code `demo@staging.example.com` in a step's input. Now you can't run the same flow against prod.
- You need to rotate a test user's password. You have to find every step that uses it.

Environments solve all three: the URL is rebased dynamically, and variables are interpolated at run time from a single source of truth.

## Creating an environment

Go to **Settings → Environments → New environment**. Fill in:

- **Label** - human-readable, e.g. "Staging"
- **Name** - slug, e.g. `staging`. Must be unique in the workspace, lowercase letters/numbers/dashes.
- **Base URL** - the origin to use for runs, e.g. `https://staging.example.com`. Path / query / hash are stripped - only the origin is kept.
- **Default** - whether new runs default to this environment. Only one env can be default at a time.

You can edit the label and base URL later, or change which environment is default. The `name` slug is immutable to keep references stable.

## Variables

A variable has:

- **Key** - `UPPER_SNAKE_CASE`, max 64 chars, must start with a letter.
- **Value** - up to 4000 chars.
- **Secret** flag - when set, the value is encrypted at rest with AES-256-GCM and only returned masked from the list endpoint.

Secret values are revealable through a separate `/reveal` endpoint that requires the workspace owner role. The CLI also gates this behind the `--reveal` flag.

### Variable substitution at run time

In any flow step's `value` field (the input action), reference a variable as `{{KEY}}`:

```
Step: input
Selector: input#email
Value: {{TEST_USER_EMAIL}}
```

When the run dispatches, the runner:

1. Loads the bound environment's variables and decrypts secrets.
2. Replaces every `{{KEY}}` token in step values with its variable value.
3. **Rebases recorded URLs** - every step's `url` field is rewritten so its origin matches the environment's `baseUrl`. Path, query, and hash are preserved.
4. Runs the flow normally.

If a `{{KEY}}` token references an unknown variable, it's left in place verbatim (no substitution, no error). The step will likely fail when typing literal `{{UNKNOWN}}` into a field - that's the symptom you're looking for.

### Origin swap example

Say a flow step records `https://prod.example.com/users/123?ref=email#tab=settings`. Bound to the `staging` environment with `baseUrl=https://staging.example.com`, the step navigates to `https://staging.example.com/users/123?ref=email#tab=settings` instead. This means a flow recorded against any one environment runs unchanged against any other.

If a step's URL can't be parsed, it's left alone - the step proceeds with the recorded value. Same if the environment has no `baseUrl` (an ad-hoc run).

## Secret hygiene

Once a secret is in scope, every place a value might leak is masked:

- **Step error messages** - if Playwright echoes a typed value into an error (e.g. timeout messages), the secret is replaced with `***` before persisting.
- **Webhook response bodies** - captured response text from generic webhooks runs through the same masking before being stored.
- **AI analysis** - the analysis prompt strips secret values before being sent to the model.

Masking only triggers if the secret value is at least 3 characters long, to avoid replacing common short tokens.

The encryption key is derived from `ENVIRONMENT_SECRET_KEY` (set in `.env`). In production, set this to a long random string. **Rotating the key invalidates every existing secret value** - there's no rolling rotation in v1.

## Reveal vs masked

The list endpoint always returns secrets as `null` with `preview: "••••••••"` so the UI can render rows without leaking values. The reveal endpoint returns plaintext but is gated by the owner role:

```bash
testimprint env get staging --reveal      # plaintext, owner only
testimprint env get staging --shell       # implies --reveal, emits export lines
testimprint env get staging               # masked
```

The CLI's `--shell` mode is great for CI:

```bash
eval "$(testimprint env get staging --shell)"
echo "Hitting $TESTIMPRINT_BASE_URL with $TEST_USER_EMAIL"
```

## Choosing an environment for a run

Three places select the environment:

1. **Run flow modal** - picks from the workspace's saved environments, defaulting to the workspace's default. You can also pick **Ad-hoc URL** to skip environments entirely.
2. **Suite schedule** - bound to one environment when created. Every dispatched run inherits it.
3. **CLI** - `--env staging` resolves the name to an id. Otherwise `--url <url>` is used.

The chosen environment's id is recorded on the `Run` row. The base URL is also denormalized to `targetUrl` and the environment name to `environment`, so historical runs stay readable even if the environment is later renamed or deleted.

## API

- `GET /api/environments`, `POST /api/environments`, `PATCH /api/environments/:id`, `DELETE /api/environments/:id`
- `GET /api/environments/:id/variables`, `POST /api/environments/:id/variables`
- `PATCH /api/environments/:id/variables/:varId`, `DELETE /api/environments/:id/variables/:varId`
- `POST /api/environments/:id/variables/:varId/reveal` - owner only, returns plaintext

See [API reference](api-reference) for full schemas.
