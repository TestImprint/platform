# Projects

Use projects to organize related work inside a workspace. A project might represent a product, service or customer journey. Everyone in the workspace can see its projects. Workspace roles, API keys and access stay the same. Use separate workspaces for separate access boundaries.

## Choose a project

Open **All projects** under the workspace name in the sidebar. On a phone, open the navigation menu first. Choose a project to narrow Tests, Suites, Test Cases, Runs, failures, visual reviews, healing, schedules, releases, requirements and plans. **No project** shows unassigned items, including items that predate projects. **All projects** clears the filter.

The browser remembers your choice separately for each account and workspace. Copy the address of a filtered list to share its scope with another workspace member. If a project has been deleted, the picker returns to All projects. Pages that always show the entire workspace say so above their content.

## Create and organize

1. Choose **New project** in the picker. Enter a unique name and an optional description.
2. Open **Tests**, **Suites** or **Test Cases**. Select one or more rows, then choose **Move to project**. You can move up to 500 selected items at a time.
3. For suites, decide whether to include their tests. For tests, decide whether to include linked cases. Included items already assigned to another project keep their assignments.
4. Open **Manage projects** to search names and descriptions or sort by name, number of items or last edit. Select a project name to open its tests. Select a count to open that list in the same project.
5. Open the **…** menu beside a project to edit or delete it. Deleting a project sends its contents to **No project** and preserves their history.

Creating and managing projects requires permission to edit flows. Moving each item requires permission to edit that kind of item. Deleting a populated project also requires those permissions.

## Assign unassigned items in bulk

Use the counts under **No project** to inspect the unassigned work. To assign every unassigned item of a particular type, open **Projects** and choose **Assign items**. Create a destination project first if the workspace has none.

1. Choose the destination and check the types to move. Only types with unassigned items you can edit appear.
2. Choose **Review assignment** and check the destination and totals. Selecting **Test cases** alone leaves tests, suites, releases, templates and requirements where they are.
3. Confirm the move. If someone changes the selection during review, the move stops. Review the updated totals before trying again.

You can assign up to 10,000 items at once this way. For a smaller selection, open the relevant list and use **Move to project**.

## How results follow projects

A run appears in the project of its test and in the project of the suite it ran with. A run appears under No project only if neither is assigned. Moving a test or suite moves its history in filtered views. It leaves the recorded definitions, evidence and approvals intact. Schedules follow their suite.

Test plans follow their release, or their suite when they have no release. A manual plan with neither follows the project of its [template](releases#reuse-a-manual-plan), if it has one. Selecting a project also filters the template list. The history of an individual template includes all its runs, including runs attached to a different release project.

## Importing cases

For CSV, TestImprint JSON and TestRail imports, choose a **Destination project**. When replacing matches, a matching external ID updates the existing case and moves it to the chosen destination. Title matching stays inside that destination. Choose **Keep current assignments** for workspace-wide matching without moving existing cases.

The API uses `projectId` on lists and edits. Use `?projectId=none` for unassigned items and send `null` to remove an assignment. Case imports use `targetProjectId` to keep the destination separate from a TestRail project ID.
