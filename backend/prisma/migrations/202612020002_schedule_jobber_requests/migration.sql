-- A request made in Jobber from the Schedule's small window (2026-12-02): one
-- row a press of Save, so a retried Save never makes a second request in
-- Jobber. The request's id is written when Jobber gives it.

CREATE TABLE "ScheduleJobberRequest" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "requestKey" TEXT NOT NULL,
  "status" "ScheduleJobberJobStatus" NOT NULL DEFAULT 'SENDING',
  "request" JSONB NOT NULL,
  "jobberRequestId" TEXT,
  "lastError" TEXT,
  "requestedById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ScheduleJobberRequest_pkey" PRIMARY KEY ("id"),
  -- Sent means Jobber has it.
  CONSTRAINT "ScheduleJobberRequest_sent_has_id" CHECK ("status" <> 'SENT' OR "jobberRequestId" IS NOT NULL)
);

CREATE UNIQUE INDEX "ScheduleJobberRequest_organizationId_requestKey_key" ON "ScheduleJobberRequest"("organizationId", "requestKey");

ALTER TABLE "ScheduleJobberRequest" ADD CONSTRAINT "ScheduleJobberRequest_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ScheduleJobberRequest" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "ScheduleJobberRequest"
  USING (
    current_setting('app.organization_id', true) = '*'
    OR "organizationId"::text = current_setting('app.organization_id', true)
  );
