-- A job made in Jobber from the Schedule's small window (2026-12-02): one row
-- a press of Save, so a retried Save never makes a second job in Jobber. The
-- job's id is written the moment Jobber gives it, before the visit is made,
-- so a failure between the two is finished on the next press and not repeated.

CREATE TYPE "ScheduleJobberJobStatus" AS ENUM ('SENDING', 'SENT', 'FAILED');

CREATE TABLE "ScheduleJobberJob" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "requestKey" TEXT NOT NULL,
  "status" "ScheduleJobberJobStatus" NOT NULL DEFAULT 'SENDING',
  "request" JSONB NOT NULL,
  "jobberJobId" TEXT,
  "jobberJobNumber" INTEGER,
  "jobberVisitId" TEXT,
  "lastError" TEXT,
  "requestedById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ScheduleJobberJob_pkey" PRIMARY KEY ("id"),
  -- Sent means Jobber has both.
  CONSTRAINT "ScheduleJobberJob_sent_has_ids" CHECK ("status" <> 'SENT' OR ("jobberJobId" IS NOT NULL AND "jobberVisitId" IS NOT NULL))
);

CREATE UNIQUE INDEX "ScheduleJobberJob_organizationId_requestKey_key" ON "ScheduleJobberJob"("organizationId", "requestKey");

ALTER TABLE "ScheduleJobberJob" ADD CONSTRAINT "ScheduleJobberJob_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ScheduleJobberJob" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "ScheduleJobberJob"
  USING (
    current_setting('app.organization_id', true) = '*'
    OR "organizationId"::text = current_setting('app.organization_id', true)
  );
