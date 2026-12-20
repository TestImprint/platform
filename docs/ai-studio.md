# AI Studio

Open **Team tools → AI Studio**. Generating a preview requires permission to write cases and an active AI provider. Each action identifies the provider, model and input categories before sending. Check the inputs first. Masking covers common credentials, URLs, emails and Qase Data fields, but can miss sensitive values and omit useful details. Only use content approved for the selected destination. No scripts run here.

- **Generate tests** loads a saved requirement, pasted text or a UTF-8 TXT, Markdown, JSON or CSV file into an editable field. Files open locally. The limit is 16,000 characters and 64 KB. Generate up to six suggestions, revise their titles and steps and save each as a separate draft.
- **Manual to automation** accepts a case with up to 60 steps and 32 KB of source. Download a Playwright TypeScript, pytest-playwright Python or NUnit Playwright C# proposal. These templates support exact text clicks, labeled field input and visible text checks. Review all actions, replace placeholders, check selectors and configure TEST_URL in a test environment. Unsupported actions and missing assertions produce deliberate failures.
- **Coverage gaps** compares supplied requirements to the 50 most recently updated matching unarchived cases. Narrow the title filter for large libraries. The model sees shortened titles and the first three shortened steps per case. Review the sampled cases and proposed links before deciding that coverage is missing.
- **Test cases → AI cleanup** works on a selection of existing cases. Generate sequential previews, stop between requests, retry an error or skip cases. Review the original alongside each editable draft. Approval creates a new draft containing the reviewed title and steps without an external link or changes to the source. Each source may contain up to 1,000 steps and 24 KiB of text. Save wanted previews before leaving.

## Workspace AI assistant

Open **AI assistant** in the top bar or under **Help and preferences**. Opening the assistant makes no request to an AI provider. Check the destination and remove private details before submitting. Each request uses the active workspace connection and counts toward the same AI budget as AI Studio.

- **Ask about a failure** and **Summarize a run** require **Review results** permission. Choose a completed run by test name or run ID. The failure tool lists failed and errored runs. The summary tool also includes passes. From a completed run page, the assistant preselects that run. Enter a question or use the suggested prompt.
- Run previews send the masked question, outcome, attempt number, durations, step counts and up to five failed steps. Each step provides a number, a recognized action and a probable failure category. Automatic evidence excludes raw errors, screenshots, selectors, URLs and request bodies. Check suggestions against the original run. The assistant leaves the recorded result and saved triage unchanged.
- **Generate tests** requires **Edit test cases** permission. Enter requirements, choose **Preview tests**, then review each suggested case. Only **Approve & save draft** creates a case. Closing the dialog discards unsaved edits.

## Usage and budgets

Usage is aggregated per workspace, provider and model for each UTC month. People who can manage integrations can set token and USD limits and input/output prices per million tokens per provider. Zero limits are unlimited. Blank prices leave requests unpriced. With a USD limit, both prices must be set before generating. Enter zero prices for free local inference. Changing rates does not reprice earlier requests.

The shared provider reserves estimated input and maximum output before each call. Reservations expire after five minutes. Reported token counts are used when available, otherwise estimates use JSON bytes divided by three. Failed transport calls count as failures without token charges. Connection probes and independent third-party inference paths are excluded. Estimates, retries outside the app, provider discounts and missing reports can cause differences from actual billing. Use provider spending controls for hard financial limits.

## Operator-managed local inference

Set OLLAMA_BASE_URL on the server to an operator-approved OpenAI-compatible endpoint. A bare origin such as http://127.0.0.1:11434 uses /v1. In containers use an address reachable from the application container. Optionally set OLLAMA_API_KEY on the server. Select **Settings → AI providers → Ollama / local**, enter an installed model ID with structured output support, test the connection and save. To offer this as the server default, set AI_PROVIDER to ollama and AI_MODEL to the model ID.

Users cannot supply a custom endpoint or workspace key for this connection. Operators must verify endpoint routing, logging and model locality before processing private data. A compatible gateway may itself forward requests elsewhere. Automatic requests remain a separate opt-in.
