-- Tasks and events made on the Schedule (2026-12-01), as Jobber's calendar has
-- them. The app's own records: none is a Jobber visit and none is sent to
-- Jobber. "mode" is the JOBBER_SCHEDULE_EDITS an item was made under, so what
-- the office made while testing is left behind at go-live.

CREATE TYPE "ScheduleItemKind" AS ENUM ('TASK', 'EVENT');

CREATE TABLE "ScheduleItem" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "kind" "ScheduleItemKind" NOT NULL,
  "mode" "JobberVisitChangeMode" NOT NULL,
  "title" TEXT NOT NULL,
  "details" TEXT NOT NULL DEFAULT '',
  "day" DATE NOT NULL,
  "startTime" TEXT,
  "durationMinutes" INTEGER NOT NULL,
  "technicianIds" UUID[],
  "completedAt" TIMESTAMP(3),
  "requestKey" TEXT NOT NULL,
  "createdById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ScheduleItem_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ScheduleItem_title_not_blank" CHECK (btrim("title") <> ''),
  CONSTRAINT "ScheduleItem_duration" CHECK ("durationMinutes" > 0 AND "durationMinutes" <= 1440),
  CONSTRAINT "ScheduleItem_start_time" CHECK ("startTime" IS NULL OR "startTime" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  -- An event is for everyone: nobody is assigned to one.
  CONSTRAINT "ScheduleItem_event_has_no_team" CHECK ("kind" <> 'EVENT' OR cardinality("technicianIds") = 0)
);

CREATE UNIQUE INDEX "ScheduleItem_organizationId_requestKey_key" ON "ScheduleItem"("organizationId", "requestKey");
CREATE INDEX "ScheduleItem_organizationId_mode_day_idx" ON "ScheduleItem"("organizationId", "mode", "day");

ALTER TABLE "ScheduleItem" ADD CONSTRAINT "ScheduleItem_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ScheduleItem" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "ScheduleItem"
  USING (
    current_setting('app.organization_id', true) = '*'
    OR "organizationId"::text = current_setting('app.organization_id', true)
  );
