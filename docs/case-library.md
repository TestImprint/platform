# Case library

Open **Test library → Test Cases**. The full library shows folders, a table and a preview panel. Compact mode starts on the simple list. Use **Show case library** or **Simple list** to switch for this visit.

## Organize cases

- Select a folder to see its cases and descendants. Counts in the folder tree and health summary cover the workspace. The table shows how many cases match your filters.
- Folders are the same suites used by the rest of the workspace. Use **New folder** to add one under the selected folder. Select a folder and use its actions menu to rename it or change its parent. Drag a folder onto another to nest it, or onto **All cases** to move it to the top level.
- Drag a case onto a folder, or onto **Unfiled** to remove its direct suite assignment. Dragging a checked case moves the whole selection. Keyboard and touch users can use **Edit selected → Folder**.
- Select the title to open the full editor, or use **Preview** to see steps, field values, case health and review controls alongside the table.

## Find and update a group

Search by title, external ID such as SHOP-123, tag or custom field value. Use **More filters** for assignee, automation and approval. Choose **Columns** to show or hide information and select a heading to sort. **Save view** remembers the filters, folder, columns and sort order. Views are private unless you choose to share them. Remove your own views in the same dialog.

The header checkbox selects the current page. **Select all matches** expands the selection across pages. Selections stay checked when you change a filter or move between pages. The toolbar reports selected cases outside the current filters. Use **Clear selection** to start over.

Choose **Edit selected** to change priority, status, assignee, automation, folder, tags or custom fields for up to 1,000 cases at once. Only the changes you specify apply. A stale selection or an invalid value cancels the whole batch. Refresh and review the latest versions before retrying. **AI cleanup** opens a separate preview workflow.

## Review a case

Case health flags blank instructions, cases with neither steps nor an automated flow, missing expectations, cases untouched for 180 days, testing hooks or repeated assertion output, missing required fields and outdated reviews. These checks help prioritize cleanup. They do not edit cases.

1. In **Preview**, fill required fields with **Edit case fields**. Complete missing steps in the full editor, or link an automated flow.
2. Choose **Submit for review**. Add a note if helpful.
3. Another person with **Edit test cases** and **Manage quality** can **Approve** the submitted version. Use **Return to draft** for revisions.
4. A quality manager with case editing rights can **Publish** the approved version. Publication sets the case status to active. Operational status and review stage are separate. Changing a case to active does not grant approval.

Editing the underlying case, its steps, linked flow or custom field values invalidates the previous review. Changes to field definitions affect all workspace approvals. Updating an assignee alone preserves approval. Review transitions are recorded with the actor and note.

## Reuse steps and define fields

Use **Shared steps** to create a reusable instruction with an optional expectation. Select cases, reopen **Shared steps**, choose the saved step and append it. Already linked cases are skipped. Saving changes to the shared instruction or expectation revises all linked copies together. If a local copy has been edited, the update stops for everyone. Expand **Linked cases** to detach the exception, or detach from the case preview. Detaching preserves the local step. A shared step can be deleted once all links are removed.

In **Custom fields**, add a field name and enter comma-separated choices for a dropdown. Leave choices empty for a text field. Mark it required to enforce completion before review. Existing cases and imported drafts can be completed later.

## Permissions

Everyone with workspace access can browse, filter and save personal views. **Edit test cases** permits changes to cases, shared steps and shared views. **Edit suites** controls folder creation, renaming and nesting. **Manage quality** together with case editing rights controls custom field definitions, approval and publication.
