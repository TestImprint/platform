# Platform glossary

Use this glossary when moving between authoring, execution, review, and release screens. The [results review guide](reviewing-results) explains how these terms fit together.

| Term | Meaning in TestImprint |
| --- | --- |
| Workspace | The team boundary for definitions, environments, runs, evidence, and permissions. Selecting another workspace changes the context of your work. |
| Flow | An executable sequence of browser, API, or supported mobile actions and assertions. A flow describes how to test a behavior. See [Flows](flows). |
| Assertion | A check of an expected outcome, such as visible text, an API status, or a native element's value. An action completing does not by itself verify the expected business result. |
| Definition version / revision | A saved point in a flow, fragment, or test case's history. Restoring earlier content creates a new revision rather than erasing history. |
| Frozen source / captured definition | The execution definition saved for a dispatched run, including expanded composition and policy. It separates historical execution from later editor changes. See [Versions and frozen runs](version-history). |
| Definition hash | A content fingerprint used to identify the definition behind evidence. A matching title alone does not establish that two results tested the same definition. |
| Run / attempt | A run records an execution attempt against a target. Automatic retries are linked attempts of the same logical run. A manual rerun creates new execution evidence. |
| Logical run | The original attempt and its automatic retries considered together for a shared quality decision. **View final retry evidence** leads to the effective attempt when it differs from the displayed run. |
| Execution status | What happened on an individual attempt: queued/pending, running, passed, failed, error, or an imported skipped outcome. It is separate from the release gate. |
| Quality verdict / release gate | The shared `pending`, `passed`, or `failed` decision after required execution and quality checks. Required visual review or missing evidence can prevent a pass. See [Runs](runs). |
| Quality policy | The configured requirements for checks such as visual approval, accessibility, performance, retries, and evidence retention. A dispatched run captures its applicable policy. |
| Flaky / quarantined | Flaky describes inconsistent observed outcomes in a comparison cohort. Quarantine marks affected evidence for special handling; a quarantined failure is not a passing release result. |
| Suite | A collection of flows dispatched together. Its flows and selected matrix combinations produce separate runs. See [Suites and schedules](suites). |
| Batch | One suite launch or grouped report import. Choose a specific batch when reviewing or exporting a suite execution so historical runs are not mixed together. |
| Matrix / dataset | A matrix expands selected browsers, environments, profiles/devices, and data rows into execution combinations. A dataset supplies the input rows; each required row contributes to the overall evidence. |
| Test case | A reviewed description of expected behavior, with manual instructions and/or a linked automation flow. It describes what must be verified. See [Test cases](test-cases). |
| Requirement | Acceptance criteria linked to reviewed test cases. Coverage checks both the accepted definitions and their qualifying evidence. See [Requirements coverage](requirements). |
| Test plan | A deliberately selected, frozen set of test cases for an execution cycle, with assignments and manual/automated evidence. |
| Release | The delivery scope containing plans and requirements whose current evidence must satisfy readiness before approval. See [Releases and test plans](releases). |
| Environment | A named execution target and variable set. Secret values are protected separately from public environment metadata. See [Environments](environments). |
| Device profile | Browser context settings such as viewport, touch, user agent, locale, and timezone. A profile emulates browser conditions; it does not allocate physical hardware. See [Devices](devices). |
| Device Lab | Registered physical devices, emulators/simulators, app builds, and configured device providers used for supported mobile web/native execution. A registration or provider configuration does not prove an active session exists. See [Device Lab](device-lab). |
| Cloud runner | A worker in the TestImprint deployment or a configured cloud execution path. It needs the selected runtime and network access to the target; the label alone does not provision a third-party provider account. |
| Private location / connector | A workspace location and its enrolled agent, used to execute supported work inside your network. The agent reports results to TestImprint; choosing it does not keep all evidence exclusively on the connector host. See [Private locations](private-locations). |
| Cohort | The compatible execution context used for comparisons, such as flow, target/environment, browser, device configuration, and app build where applicable. Incompatible contexts should not share a baseline. |
| State snapshot | A retained before/after DOM tree or native accessibility hierarchy for a step. Snapshot Explorer reconstructs a passive view; it does not resume the live application. See [Snapshot Explorer](snapshot-explorer). |
| Screenshot | A captured image of application pixels at a point in time. It complements structural snapshots and may contain application data. |
| Replay / session video | A replay shows a retained authoring interaction recording where available; a session video records supported device execution. Neither is a new execution of the test. |
| Artifact | A retained evidence file, such as a screenshot, snapshot, event chunk, video, log, or page source. Availability depends on capture support, access, integrity, and retention. |
| Visual baseline | An accepted reference image for a compatible comparison context. **Approve baseline** promotes an expected current appearance; visual acceptance does not excuse other failed checks. |
| Healing suggestion | A proposed replacement selector. A successful in-run repair can mark a step healed; approving the suggestion updates future flow execution. |
| Report import | External framework outcomes and metadata added to run history. JUnit XML is a result format, not executable test instructions. See [JUnit reporting](junit-reporting). |
| Generated project / generation ID | An exported automation project tied to a frozen source definition and export options. Its generation identity can link returned reports to that source; edited generated files can differ from the original definition. See [Automation code generation](automation-codegen). |
| Lab job status and gate | A laboratory job's completion state and its measured quality decision. A completed fuzz, mutation, coverage, or security job can still have a failed gate. See [Advanced quality](quality-lab). |
