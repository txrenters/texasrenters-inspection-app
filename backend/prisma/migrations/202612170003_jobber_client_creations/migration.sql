-- A Jobber client and property made for a Propertyware home Jobber did not
-- have (the office, 2026-12-17: "what if we get the address in PW then auto
-- create ... a new client if it is NTM"). One row a home, so a home is made in
-- Jobber once; the client's id is written the moment Jobber gives it, before
-- the property is made, so a failure between the two is finished on the next
-- press with that same client and not repeated.

CREATE TABLE "JobberClientCreation" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "propertywareBuildingId" UUID NOT NULL,
  "status" "ScheduleJobberJobStatus" NOT NULL DEFAULT 'SENDING',
  "jobberClientId" TEXT,
  "jobberPropertyId" TEXT,
  "lastError" TEXT,
  "requestedById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "JobberClientCreation_pkey" PRIMARY KEY ("id"),
  -- Sent means Jobber has both.
  CONSTRAINT "JobberClientCreation_sent_has_ids" CHECK ("status" <> 'SENT' OR ("jobberClientId" IS NOT NULL AND "jobberPropertyId" IS NOT NULL))
);

CREATE UNIQUE INDEX "JobberClientCreation_organizationId_propertywareBuildingId_key" ON "JobberClientCreation"("organizationId", "propertywareBuildingId");
CREATE INDEX "JobberClientCreation_organizationId_createdAt_idx" ON "JobberClientCreation"("organizationId", "createdAt");

ALTER TABLE "JobberClientCreation" ADD CONSTRAINT "JobberClientCreation_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "JobberClientCreation" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "JobberClientCreation"
  USING (
    current_setting('app.organization_id', true) = '*'
    OR "organizationId"::text = current_setting('app.organization_id', true)
  );
