-- A task made on the Schedule reaches the phone of whoever it is for
-- (2026-12-08; the office: "it requires a photo evidence on this task too, add
-- an option to track time too"). A task holds whether it needs a photograph
-- before it is completed, whether its time is tracked, when it was started and
-- who started and completed it; and its photographs have their own table.
-- Additive: every task made before this needs no photograph and has no clock,
-- as it was.

ALTER TABLE "ScheduleItem"
  ADD COLUMN "photoRequired" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "trackTime" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "startedAt" TIMESTAMP(3),
  ADD COLUMN "startedById" UUID,
  ADD COLUMN "completedById" UUID;

-- An event is for everyone and is never done by anybody: only a task has these.
ALTER TABLE "ScheduleItem" ADD CONSTRAINT "ScheduleItem_task_only"
  CHECK ("kind" = 'TASK' OR ("photoRequired" = false AND "trackTime" = false AND "startedAt" IS NULL));

-- A clock never runs backwards.
ALTER TABLE "ScheduleItem" ADD CONSTRAINT "ScheduleItem_started_before_completed"
  CHECK ("startedAt" IS NULL OR "completedAt" IS NULL OR "startedAt" <= "completedAt");

CREATE TABLE "ScheduleItemPhoto" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "scheduleItemId" UUID NOT NULL,
  "storageKey" TEXT NOT NULL,
  "mimeType" TEXT NOT NULL,
  "sizeBytes" INTEGER NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "takenById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ScheduleItemPhoto_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ScheduleItemPhoto_size" CHECK ("sizeBytes" > 0)
);

-- A retried upload returns the photograph already kept.
CREATE UNIQUE INDEX "ScheduleItemPhoto_scheduleItemId_idempotencyKey_key"
  ON "ScheduleItemPhoto"("scheduleItemId", "idempotencyKey");
CREATE UNIQUE INDEX "ScheduleItemPhoto_storageKey_key" ON "ScheduleItemPhoto"("storageKey");
CREATE INDEX "ScheduleItemPhoto_organizationId_scheduleItemId_idx"
  ON "ScheduleItemPhoto"("organizationId", "scheduleItemId");

ALTER TABLE "ScheduleItemPhoto" ADD CONSTRAINT "ScheduleItemPhoto_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ScheduleItemPhoto" ADD CONSTRAINT "ScheduleItemPhoto_scheduleItemId_fkey"
  FOREIGN KEY ("scheduleItemId") REFERENCES "ScheduleItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ScheduleItemPhoto" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "ScheduleItemPhoto"
  USING (
    current_setting('app.organization_id', true) = '*'
    OR "organizationId"::text = current_setting('app.organization_id', true)
  );
