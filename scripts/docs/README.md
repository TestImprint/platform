# Documentation screenshots

These scripts capture the application UI for the public user guides. They use fictional demonstration records in a disposable workspace, not the application's normal database. A screenshot explains a workflow; it does not certify that a customer application, cloud provider, or physical device was tested.

## Refresh the images

Install the repository dependencies and the Chromium version matched to the installed Playwright package, then build the application:

```sh
npm ci
npx playwright install chromium
npm run build
npm run docs:screenshots
npm run build
```

If Chromium is installed in a separate cache, pass the same `PLAYWRIGHT_BROWSERS_PATH` when installing and running captures. For example:

```sh
PLAYWRIGHT_BROWSERS_PATH=/private/tmp/testimprint-docs-browsers npx playwright install chromium
PLAYWRIGHT_BROWSERS_PATH=/private/tmp/testimprint-docs-browsers npm run docs:screenshots
```

Build once before capturing and keep `dist` unchanged until the scripts finish. Build again afterward to copy the refreshed images into `dist` and publish their current dimensions and provenance. For a focused refresh, run one capture script against the initial build:

```sh
node --import tsx scripts/docs/capture-core.mjs
node --import tsx scripts/docs/capture-devices.mjs
node --import tsx scripts/docs/capture-reporting.mjs
```

| Script | Images in `public/docs/images/` |
| --- | --- |
| `capture-core.mjs` | `record-browser-flow.png`, `flow-run-setup.png`, `snapshot-explorer.png`, `platform-health.png` |
| `capture-devices.mjs` | `browserstack-setup.png`, `device-setup.png` |
| `capture-reporting.mjs` | `reporter-import.png`, `automation-export.png` |

## Keep captures isolated and reproducible

Use the shared `createCaptureApp({ key })` helper for a fresh temporary database, local HTTP server, signed-in page, and cleanup. Do not point a capture at an existing user database, reuse a normal browser profile, or copy a user's session cookie. Keep fixture storage inside the capture's temporary directory. Close the browser and server and remove temporary data in a `finally` block.

Use dedicated fictional names and reserved example domains or owned local fixtures. Leave schedules, notifications, paid providers, and unrelated workers inactive. Never add real access keys merely to make a screenshot look connected. Cloud setup should show its actual unverified state; device setup should state when hardware is offline or unavailable. Label seeded run/report evidence as demonstration data rather than implying a real external execution.

Wait for the intended heading, saved data, loaded images, and fonts before capturing. For Snapshot Explorer, also wait for visible text inside the reconstructed preview, select the intended step and phase, and reset canvas scroll positions. A loaded iframe alone does not prove that useful content is painted. Avoid loading spinners, open account menus, unrelated tooltips, and transient notifications unless the guide explains that state.

Add numbered callouts through `captureGuide(page, { file, target, callouts })`. Each callout specifies a locator and number, with optional position and offset. Use `target` for a focused region when the surrounding page distracts from the instruction. The helper adds badges to the browser DOM before capture; do not paint controls, labels, or results into an image afterward. Keep badges away from the controls and text they identify.

## Update the guide and provenance together

The shared `public/docs/images/manifest.json` merges entries by image filename. Keep each entry's capture time in UTC, viewport, route pattern, callout numbers, SHA-256, and image dimensions synchronized with its asset. Route provenance must omit hostnames, record identifiers, query strings, and credentials. Use a route pattern such as `/dashboard/runs/:id` where appropriate.

Reference the asset from the relevant Markdown guide with useful alt text. Add a short numbered caption that describes the visible action or state and matches the badges. Include the last-captured date and demonstration context. Avoid claims such as “latest version” or “connected device” when the image does not establish them. Reuse the same asset across guides when it shows the same state.

Before publishing a refresh:

1. Open every changed PNG and confirm its text is readable, its key content is painted, and its callouts match the caption.
2. Inspect all visible application data, URLs, names, and fields. Masking is not a substitute for this review; screenshots can retain data even when secret inputs are protected.
3. Check the manifest entries and update the guide's alt text, numbered caption, and capture date when needed.
4. Run `npm run test:docs` and, against the same fresh build, `npm run test:ui:docs`.
5. Review each affected guide in the application at desktop and phone widths. Ensure the image fits its article and can be read at full size.

Commit the changed assets, manifest, capture script changes, and guide text together. Do not commit temporary databases, authentication material, browser profiles, or unrelated test screenshots.
