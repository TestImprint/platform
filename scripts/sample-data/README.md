# Sample storefront data

Populate an **existing** managed workspace without replacing its records or changing its login:

```sh
PLAYWRIGHT_BROWSERS_PATH=/tmp/testimprint-release-browsers npm run seed:samples -- --email local-tester@testimprint.test --workspace <workspace-id>
npm run seed:samples:verify -- --email local-tester@testimprint.test --workspace <workspace-id>
```

The browser path above is the cache installed for this local workspace. Other machines can use their normal installed Playwright Chromium. `--skip-images` skips image generation when no browser is installed. The loader requires an owner/admin membership and an unambiguous target workspace. Take a database backup before importing.

The fixture adds 10 browser/API/hybrid flows, 19 cases, 4 suites, 193 historical runs, 3 environments, 4 device profiles, reusable fragments, datasets, paused schedules, sample team members, healing/quality examples, 4 releases, 6 plans, and 14 requirements. Coverage includes passed, failed, stale, blocked, retest, untested, and uncovered examples. Watermarked local screenshots and registered artifacts support visual review.

All data is fictional and explicitly labeled Sample, demo, or synthetic. Run rows represent synthetic history; they were not executed against a customer application. Environment URLs use reserved `.test` domains, and credentials are fake values stored with the application's encryption. Replace these targets and data before executing flows against your own application.

Tracker connections are disabled, schedules paused, notification policies disabled, and the sample private location inactive/offline. The loader does not dispatch jobs or contact issue trackers. Screenshots render a local HTML fixture; the loader requires local artifact storage for those images. Three fictional members use `.test` addresses and random, undisclosed login credentials.

A workspace-scoped completion marker makes subsequent imports a no-op, preserving edits made to sample records. One transaction contains the database import. The dedicated delivery-policy case is revised after its plan/requirement snapshots are created so stale evidence is visible immediately. The older seed at `prisma/seed.ts` is separate and is not used by this command.
