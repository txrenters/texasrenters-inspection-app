-- The tasks on Jobber's calendar, as the sync last read them (2026-12-08): the
-- office asked for "Key information" on the Schedule. Jobber's copy only: the
-- app never writes one, and a task Jobber no longer has in the sync's window is
-- deleted here. The instructions can hold key and lockbox codes.

CREATE TABLE "JobberTask" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "jobberTaskId" TEXT NOT NULL,
  "startAt" TIMESTAMP(3) NOT NULL,
  "payload" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "JobberTask_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "JobberTask_id_not_blank" CHECK (btrim("jobberTaskId") <> ''),
  CONSTRAINT "JobberTask_payload" CHECK (jsonb_typeof("payload") = 'object')
);

CREATE UNIQUE INDEX "JobberTask_organizationId_jobberTaskId_key" ON "JobberTask"("organizationId", "jobberTaskId");
CREATE INDEX "JobberTask_organizationId_startAt_idx" ON "JobberTask"("organizationId", "startAt");

ALTER TABLE "JobberTask" ADD CONSTRAINT "JobberTask_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "JobberTask" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "JobberTask"
  USING (
    current_setting('app.organization_id', true) = '*'
    OR "organizationId"::text = current_setting('app.organization_id', true)
  );
