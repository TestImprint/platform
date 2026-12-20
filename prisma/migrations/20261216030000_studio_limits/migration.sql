-- Apply limits at the write boundary, including imports, connector and worker writes.
-- No policy means unlimited. Lowering a limit never deletes existing records.
CREATE TRIGGER "studio_case_quota" AFTER INSERT ON "TestCase"
WHEN EXISTS (
  SELECT 1 FROM "LabRecord" p WHERE p."workspaceId" = NEW."workspaceId"
  AND p.kind = 'studio.limits' AND json_extract(p.data,'$.cases') > 0
  AND (SELECT count(*) FROM "TestCase" WHERE "workspaceId"=NEW."workspaceId") > json_extract(p.data,'$.cases')
)
BEGIN
  SELECT RAISE(ABORT, 'Workspace case quota reached');
END;

CREATE TRIGGER "studio_artifact_quota" AFTER INSERT ON "Artifact"
WHEN EXISTS (
  SELECT 1 FROM "LabRecord" p WHERE p."workspaceId" = NEW."workspaceId"
  AND p.kind = 'studio.limits' AND json_extract(p.data,'$.storageMiB') > 0
  AND (SELECT sum("byteSize") FROM "Artifact" WHERE "workspaceId"=NEW."workspaceId") > 1048576 * json_extract(p.data,'$.storageMiB')
)
BEGIN
  SELECT RAISE(ABORT, 'Workspace artifact quota reached');
END;

CREATE TRIGGER "studio_artifact_growth" AFTER UPDATE OF "byteSize" ON "Artifact"
WHEN NEW."byteSize" > OLD."byteSize" AND EXISTS (
  SELECT 1 FROM "LabRecord" p WHERE p."workspaceId" = NEW."workspaceId"
  AND p.kind = 'studio.limits' AND json_extract(p.data,'$.storageMiB') > 0
  AND (SELECT sum("byteSize") FROM "Artifact" WHERE "workspaceId"=NEW."workspaceId") > 1048576 * json_extract(p.data,'$.storageMiB')
)
BEGIN
  SELECT RAISE(ABORT, 'Workspace artifact quota reached');
END;

-- Prisma SQLite stores DateTime in milliseconds. Permanent baselines stay permanent.
CREATE TRIGGER "studio_retention_new" AFTER INSERT ON "Artifact"
WHEN NEW."expiresAt" IS NOT NULL 
BEGIN
  UPDATE "Artifact" SET "expiresAt" = (
    SELECT CAST(strftime('%s','now') AS INTEGER)*1000 + json_extract(p.data,'$.days')*86400000
    FROM "LabRecord" p WHERE p."workspaceId"=NEW."workspaceId" AND p.kind='studio.limits'
  ) WHERE id=NEW.id AND EXISTS (
    SELECT 1 FROM "LabRecord" p WHERE p."workspaceId"=NEW."workspaceId" AND p.kind='studio.limits'
    AND json_extract(p.data,'$.days')>0
    AND NEW."expiresAt" > CAST(strftime('%s','now') AS INTEGER)*1000 + json_extract(p.data,'$.days')*86400000
  );
END;

CREATE TRIGGER "studio_retention_change" AFTER UPDATE OF "expiresAt" ON "Artifact"
WHEN NEW."expiresAt" IS NOT NULL AND (OLD."expiresAt" IS NULL OR NEW."expiresAt" > OLD."expiresAt")
BEGIN
  UPDATE "Artifact" SET "expiresAt" = (
    SELECT CAST(strftime('%s','now') AS INTEGER)*1000 + json_extract(p.data,'$.days')*86400000
    FROM "LabRecord" p WHERE p."workspaceId"=NEW."workspaceId" AND p.kind='studio.limits'
  ) WHERE id=NEW.id AND EXISTS (
    SELECT 1 FROM "LabRecord" p WHERE p."workspaceId"=NEW."workspaceId" AND p.kind='studio.limits'
    AND json_extract(p.data,'$.days')>0
    AND NEW."expiresAt" > CAST(strftime('%s','now') AS INTEGER)*1000 + json_extract(p.data,'$.days')*86400000
  );
END;
