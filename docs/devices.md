# Devices and mobile testing

Open **Device profiles** to create a named browser context from a desktop, iPhone, Pixel, or iPad preset. Owners and admins can manage profiles; other workspace members can select them for execution.

Profiles configure viewport width and height, scale factor, mobile layout, touch input, user agent, locale, timezone, color scheme, and reduced motion. They emulate a browser context, not physical device hardware or native applications. Firefox in the installed Playwright runtime does not support mobile layout; choose Chromium or WebKit for profiles with mobile layout enabled.

## Run across profiles

Choose a profile under **Browser & runner** in the flow run dialog. In a suite, use **Browser & runner matrix** to select emulation profiles alongside browsers, environments, and datasets. The runner creates every selected combination and release readiness evaluates them all. Leaving the profile selection empty uses the default 1280 × 720 desktop context.

Each dispatch captures its profile options. Editing or deleting a profile preserves existing run evidence and retries. Changing a profile's options creates a new comparison cohort. Visual baselines, historical comparisons, flake rates, and failure verification keep device cohorts separate, alongside browser and environment.

Private connector execution applies the same captured options. Make sure the connector has the requested browser runtime installed.

## API

`GET /api/device-profiles` returns `{ profiles, presets }`. Create with `POST /api/device-profiles`, edit with `PATCH /api/device-profiles/:id`, and delete with `DELETE /api/device-profiles/:id`. Writes accept a name and complete validated `config` object. A flow dispatch accepts `deviceProfileId`; a suite's `executionConfig.deviceProfileIds` selects its matrix. Use `desktop` in that list to include the default context.
