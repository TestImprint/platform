-- Existing selector manifests and their enabled state remain unchanged.
-- Malformed legacy rows have no capability and are ignored by the recorder.
CREATE UNIQUE INDEX "WorkspaceAddon_one_enabled_per_capability"
    ON "WorkspaceAddon" (
        "workspaceId",
        CASE WHEN json_valid("manifest") THEN json_extract("manifest", '$.capabilities[0]') END
    )
    WHERE "enabled" = 1;

DROP INDEX "WorkspaceAddon_one_enabled_per_workspace";
