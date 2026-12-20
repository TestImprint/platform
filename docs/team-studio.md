# Team tools

In compact mode, expand **More** to find these pages. Each tool works in the active workspace. Switch workspaces to see another project.

## Plan and distribute work

Open [QA board](/dashboard/studio?tab=board) and use **New task**. Choose a priority, assignee, due date and optional case. Drag a card between columns, or use **Edit** and choose a status. Moving a card does not change the linked case or its test results. Members with planning access can change tasks.

**Balance plan work** distributes unassigned open test plan cases among reviewers you select. Each case counts as one unit. TestImprint counts open work across draft and active plans, then gives each new case to the least busy selected reviewer. Check the proposed additions before applying them. If assignments changed after your preview, refresh and preview again. Existing assignments stay in place.

Open [My dashboard](/dashboard/studio?tab=overview) and choose **Customize**. Use the arrows or drag widgets, change their width or hide them, then save. Hidden widgets can be added again. This layout is private to you in this workspace. Narrow screens stack the widgets.

## Report on a release

Open [Release reports](/dashboard/studio?tab=reports) and choose a release. The score uses the same plan results and active requirement coverage as [Releases](/docs/releases). Stale evidence needs a fresh result. Cases awaiting review appear separately so you can follow up without changing the release gate.

Members with sharing permission can create a read-only stakeholder link for 1, 7 or 30 days. The link shows a frozen copy of the release title, timestamp and counts. Anyone with the full link can open it. Check the title for sensitive information first. Copy the URL when you create it and use **Revoke link** to stop future access.

With both integration and schedule permissions, select an enabled email, Slack, Discord or webhook destination, a future local date and a frequency. Email requires server-side delivery configuration. Each report contains refreshed counts and the release name. The schedule follows a fixed UTC time, so local delivery can shift with daylight saving time. The server checks the original manager’s permissions and destination before sending. A delivery error pauses future attempts. Review delivery history before replacing a paused schedule to avoid sending a duplicate. Cancelling stops future deliveries.

## Workspace controls

Open [Workspace controls](/dashboard/studio?tab=admin) with permission to manage operations.

- **Projects**. Owners can create an isolated workspace for a project and give selected people their own roles. The new workspace starts empty. Use the workspace switcher and [team settings](/docs/workspaces) to manage granular permissions. Credentials, SSO, quotas and membership are independent. Removing someone from the parent leaves their separate project membership intact.
- **Directory groups**. Owners can map exact group names or IDs on a configured SSO connection. Rules apply when a linked member signs in again through that connection. They replace custom overrides, use the lowest matching role and default to viewer for missing or unmatched groups. They never change an owner or create an account. Remove all rules to stop managing roles through this connection. Previous assignments remain until changed.
- **Quotas**. Set a case count or total size in MiB for tracked artifacts. Zero disables the limit. Existing data remains available when limits decrease. Delete unneeded items or raise the limit to allow further growth. Storage usage excludes the database itself, backups and files outside the artifact registry.
- **Retention**. A nonzero day limit caps the lifetime of newly expiring evidence. Earlier expiry dates and permanent baselines remain intact. The existing cleanup worker removes expired files and records in batches. Changing a limit does not expire older evidence retroactively.
- **Audit**. Filter by actor, action or target type. CSV exports omit metadata and network details. Review access before distributing the file.
- **Appliance**. Follow the [offline update procedure](/docs/update-center). An operator must perform maintenance on the host.

For test authoring, see the [case library](/docs/case-library), [AI Studio](/docs/ai-studio) and [Automation Studio](/docs/automation-studio).
