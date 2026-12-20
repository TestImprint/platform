# Tabs, popups and embedded frames

Browser journeys can address a named tab and a path of iframe selectors. These are execution contexts, so an assertion or input uses the selected frame rather than searching the top-level document.

In the flow editor, add **Browser context** to open a tab, wait for a popup, switch or close a tab, enter a frame, or leave one or more frames. `main` names the first tab. Automatically discovered tabs receive `tab-1`, `tab-2`, and so on. Use explicit names for authored journeys. A popup action with a trigger selector arms its listener before clicking, avoiding a popup race. Closing the last tab is rejected.

Every ordinary browser step also offers a tab name and an outer-to-inner iframe selector path. An empty path selects the tab's main document. Selectors resolve through real frame handles, including cross-origin frames; they do not bypass browser security or execute arbitrary page scripts. Frame depth is limited to eight, and context waits are bounded.

The cloud recorder reports discovered tabs and lets you switch the live screen between them. Recorded click/change actions retain their source tab and iframe path. Password fields become a runtime `{{PASSWORD}}` reference. The recorder's session replay remains attached to the primary tab; execution screenshots and captured DOM evidence follow the actual step context. Do not treat primary-tab replay as a full multi-tab video.

These actions run on TestImprint cloud browsers and configured BrowserStack desktop targets. Native and private execution paths reject unsupported context definitions. Playwright TypeScript exports include tab/frame context behavior; other export targets produce a capability error instead of flattening the journey.

The real-browser regression is `node --import tsx test/browser-context.mjs`. Expanded export coverage is `node --import tsx test/codegen-expanded.mjs`.
