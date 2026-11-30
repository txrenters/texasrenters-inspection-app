-- What the office changes on a Jobber visit from the Schedule's windows
-- (2026-12-01): the team, the schedule, the title and instructions, done,
-- deleted. A TEST change is shown on the Schedule only and can never be
-- recorded as sent: the office starts fresh at go-live.

CREATE TYPE "JobberVisitChangeKind" AS ENUM ('TEAM', 'SCHEDULE', 'DETAILS', 'COMPLETE', 'DELETE');
CREATE TYPE "JobberVisitChangeMode" AS ENUM ('TEST', 'LIVE');

CREATE TABLE "JobberVisitChange" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "jobberVisitId" TEXT NOT NULL,
  "kind" "JobberVisitChangeKind" NOT NULL,
  "mode" "JobberVisitChangeMode" NOT NULL,
  "value" JSONB NOT NULL,
  "status" "JobberOutboundStatus" NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastError" TEXT,
  "sentAt" TIMESTAMP(3),
  "requestedById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "JobberVisitChange_pkey" PRIMARY KEY ("id"),
  -- A test change is never sent, so it can never be written down as sent.
  CONSTRAINT "JobberVisitChange_test_never_sent" CHECK (
    "mode" <> 'TEST' OR ("sentAt" IS NULL AND "attempts" = 0 AND "status" = 'PENDING')
  )
);

CREATE UNIQUE INDEX "JobberVisitChange_organizationId_jobberVisitId_kind_mode_key"
  ON "JobberVisitChange"("organizationId", "jobberVisitId", "kind", "mode");
CREATE INDEX "JobberVisitChange_organizationId_mode_status_nextAttemptAt_idx"
  ON "JobberVisitChange"("organizationId", "mode", "status", "nextAttemptAt");

ALTER TABLE "JobberVisitChange" ADD CONSTRAINT "JobberVisitChange_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "JobberVisitChange" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "JobberVisitChange"
  USING (
    current_setting('app.organization_id', true) = '*'
    OR "organizationId"::text = current_setting('app.organization_id', true)
  );
