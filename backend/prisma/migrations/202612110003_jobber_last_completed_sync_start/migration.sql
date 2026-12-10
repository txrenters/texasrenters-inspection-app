-- When the last run of the Jobber sync that read the whole rolling window started.
-- Pages read it to tell a visit that left Jobber's day from one a run under way
-- has not reached yet. Filled from the last run that finished, if it finished.
ALTER TABLE "JobberConnection" ADD COLUMN "lastCompletedSyncStartedAt" TIMESTAMP(3);

UPDATE "JobberConnection"
SET "lastCompletedSyncStartedAt" = "lastSyncStartedAt"
WHERE "lastSyncStartedAt" IS NOT NULL
  AND "lastSyncCompletedAt" IS NOT NULL
  AND "lastSyncCompletedAt" >= "lastSyncStartedAt";
