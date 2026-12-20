# Snapshot Explorer and failure timeline

Open a run and use **Snapshot Explorer** to inspect captured execution state. New cloud browser runs and current private connectors capture the document before and after each action. Supported mobile runs capture either the browser DOM or the native accessibility hierarchy. Existing runs are unchanged and may have no captures.

Each capture belongs to an immutable run attempt, frozen flow revision, browser/device cohort, environment, and app build. This connects the state you see to the exact test that produced it, including after the flow has been edited.

## Inspect and compare

![Snapshot Explorer displaying the changed checkout confirmation, the captured receipt element and assertion review controls](/docs/images/snapshot-explorer.png "Demo workspace captured 2026-11-18. 1 choose the after-click capture; 2 inspect the frozen page; 3 find the receipt element; 4 review an assertion. This is retained evidence from an actual local demo execution.")


1. Choose a step and its **Before** or **After** state. The run verdict and attempt stay visible as you scroll through the evidence.
2. Click the captured preview or search the element tree to inspect a selector, text, attributes, and bounds.
   Use **Fit width** for an overview, **Actual size** or the zoom selector for readable detail, and scroll inside the canvas to pan. **Hide inspector** frees more room on wide screens. **Expand preview** opens a larger view; press Escape to return. On a phone, swipe through steps and find the inspector below the preview. Zoom preserves the captured viewport and its element coordinates.
3. Compare with the before state to see added, removed, and changed elements. Comparison with the **last passing run** requires a retained canonical passing result for the same step, target origin, environment identity, browser, and device cohort. Quarantined results and superseded retry parents are excluded.
4. Use **Review assertion** to create an assertion draft. Review literal values and substitute variables where needed. **Add assertion to flow** inserts it beside the captured action and creates a new definition revision. If the source flow changed, the operation refuses the edit so the draft can be reviewed against its current definition. Captures from dependencies, setup, and fragments require review in their own editor.

The document preview is passive: scripts, requests, navigation, forms, and external resources are disabled. Computed styles retain useful layout context, while external fonts, images, embedded frames, and shadow content may differ from the original. Use the actual step screenshots for pixel-level visual evidence. Native captures show the accessibility tree with the retained after-step screenshot; a before hierarchy does not imply a separate before screenshot was recorded.

## Correlated execution events

**Failure timeline** groups step boundaries, API actions, navigation, console messages, uncaught page errors, failed requests, HTTP errors, device actions, and native quality checks by run-relative time and step. Network capture stores method, origin/path, status, type, and timing, rather than request bodies or authorization headers. Existing API evidence remains available on its step.

Filter the timeline by event type or the selected step. When the device recording includes a timing origin, click an event time to seek the video. Alignment is approximate because driver and transport timing surround recording startup. Events outside the recording interval do not seek to an unrelated frame. Older recordings without timing metadata keep their normal controls.

## Privacy, retention, and ownership

Password/hidden/private DOM fields, explicitly sensitive selectors, and known environment, account, session, and captured secrets are masked. Runtime diagnostics also mask common token/credential assignments. Screenshots mask password/private fields and tracked sensitive selectors. Mobile video is withheld when secret fields were used. Use dedicated test accounts and mark additional application-specific fields sensitive.

Captures are validated passive trees or bounded event envelopes, compressed with gzip, and saved in the authenticated artifact store. JSON expansion is limited to 2MB per object. The per-run storage budget is 32MB compressed and 1,000 observation objects; browser capture additionally limits itself to 250 snapshots, 3,000 elements per snapshot, and 3,000 events. Capture truncation and persistence problems appear as notes rather than fabricated evidence. Required quality checks retain their separate fail-closed behavior.

Artifact writes require the current execution owner and cannot replace another attempt's files. Downloads enforce workspace access and expiry. Retention follows the quality policy captured with the run. The inspector verifies checksums before reading data; expired or corrupted objects are reported unavailable.

Private connectors must advertise the current evidence capability. Browser evidence uses a fenced job token and heartbeat; older connectors retain their prior execution protocol without claiming managed data jobs they cannot execute.

## API

- `GET /api/runs/:id/inspector` — provenance, capture index, correlated events and session artifacts.
- `GET /api/runs/:id/inspector/snapshots/:snapshotId` — a validated passive capture.
- `GET /api/runs/:id/inspector/snapshots/:snapshotId/compare?against=before|passing` — a structural comparison within the matching execution context.
- `POST /api/runs/:id/inspector/assertions` — `{snapshotId,nodeId,assertion,apply:false}` drafts an assertion; `apply:true` explicitly applies it with definition-version checks. Requires flow write permission.

Snapshot inspection is read-only. It restores a view of captured state; it does not rewind a live application or repeat its actions.
