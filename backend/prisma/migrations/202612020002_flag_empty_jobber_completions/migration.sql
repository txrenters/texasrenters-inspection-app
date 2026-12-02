-- Move-ins and move-outs Jobber completed before the app had sent anything
-- (2026-12-02). From this release the Jobber sync flags such a completion as
-- it happens (`completeFromJobber`). This flags the ones it closed before, so
-- the office sees those on the inspections list too: 8 in production on 12-02,
-- from 09-08 to 11-19, flagged with this release as asked for on 12-02.
--
-- Only inspections the sync itself closed (an INSPECTION_COMPLETED_FROM_JOBBER
-- audit row) and that are still as it left them: COMPLETED, never started, not
-- finalized, no reason given, and no video or photo on the server. A visit the
-- sync created already finished is history walked elsewhere, and is left
-- alone. The reason is `NOTHING_FROM_APP_REASON` in shared/src/contracts/visit-state.ts,
-- word for word. Each inspection flagged gets an audit row saying so.
WITH flagged AS (
  UPDATE "Inspection" AS i
     SET "completionBlockedReason" = 'Completed in Jobber with nothing from the app: it was never started on the phone, and no video or photo had reached the server.',
         "updatedAt" = now()
   WHERE i."inspectionType" IN ('MOVE_IN', 'MOVE_OUT')
     AND i."status" = 'COMPLETED'
     AND i."startedAt" IS NULL
     AND i."finalizedAt" IS NULL
     AND i."completionBlockedReason" IS NULL
     AND EXISTS (
       SELECT 1
         FROM "AuditLog" AS a
        WHERE a."organizationId" = i."organizationId"
          AND a."entityType" = 'Inspection'
          AND a."entityId" = i."id"::text
          AND a."action" = 'INSPECTION_COMPLETED_FROM_JOBBER'
     )
     AND NOT EXISTS (SELECT 1 FROM "InspectionMedia" AS m WHERE m."inspectionId" = i."id")
     AND NOT EXISTS (SELECT 1 FROM "InspectionPhoto" AS p WHERE p."inspectionId" = i."id")
  RETURNING i."id", i."organizationId"
)
INSERT INTO "AuditLog" ("id", "organizationId", "action", "entityType", "entityId", "metadata", "createdAt", "updatedAt")
SELECT gen_random_uuid(),
       flagged."organizationId",
       'INSPECTION_FLAGGED_NOTHING_FROM_APP',
       'Inspection',
       flagged."id"::text,
       jsonb_build_object('appEvidence', false, 'flaggedNothingFromApp', true, 'backfill', true),
       now(),
       now()
  FROM flagged;
