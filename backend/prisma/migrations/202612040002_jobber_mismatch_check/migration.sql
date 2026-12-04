-- The daily check that work here and in Jobber agree (2026-12-04): one row a
-- run, every difference the Day view finds from a week back to two weeks
-- ahead. Read from what the sync stored; nothing here is sent anywhere.

CREATE TABLE "JobberMismatchCheck" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "trigger" TEXT NOT NULL,
  "checkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "fromDate" DATE NOT NULL,
  "toDate" DATE NOT NULL,
  "syncCompletedAt" TIMESTAMP(3),
  "syncStale" BOOLEAN NOT NULL,
  "mismatches" JSONB NOT NULL,
  "otherWork" INTEGER NOT NULL,
  CONSTRAINT "JobberMismatchCheck_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "JobberMismatchCheck_trigger" CHECK ("trigger" IN ('SCHEDULE', 'CONSOLE')),
  CONSTRAINT "JobberMismatchCheck_days" CHECK ("fromDate" <= "toDate"),
  CONSTRAINT "JobberMismatchCheck_list" CHECK (jsonb_typeof("mismatches") = 'array'),
  CONSTRAINT "JobberMismatchCheck_other_work" CHECK ("otherWork" >= 0)
);

CREATE INDEX "JobberMismatchCheck_organizationId_checkedAt_idx"
  ON "JobberMismatchCheck"("organizationId", "checkedAt" DESC);

ALTER TABLE "JobberMismatchCheck" ADD CONSTRAINT "JobberMismatchCheck_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "JobberMismatchCheck" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "JobberMismatchCheck"
  USING (
    current_setting('app.organization_id', true) = '*'
    OR "organizationId"::text = current_setting('app.organization_id', true)
  );
