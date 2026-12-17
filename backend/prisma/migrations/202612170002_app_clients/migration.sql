-- Clients made in this app (the office, 2026-12-17: "can we add a feature to
-- add new client and their address the same how as jobber works?"). A client
-- is who work is done for at an address that is not a managed home. Its
-- addresses are rows of propertyware_buildings with "sourceSystem" 'client',
-- which no Propertyware sync query reads, and point back at it here.

CREATE TABLE "AppClient" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "requestKey" UUID NOT NULL,
    "title" TEXT,
    "firstName" TEXT,
    "lastName" TEXT,
    "companyName" TEXT,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "email" TEXT,
    "leadSource" TEXT,
    "contacts" JSONB NOT NULL DEFAULT '[]',
    "billingAddress" JSONB,
    "createdById" UUID,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AppClient_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AppClient_organizationId_requestKey_key" ON "AppClient"("organizationId", "requestKey");
CREATE INDEX "AppClient_organizationId_name_idx" ON "AppClient"("organizationId", "name");

ALTER TABLE "AppClient" ADD CONSTRAINT "AppClient_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "propertyware_buildings" ADD COLUMN "appClientId" UUID;
CREATE INDEX "propertyware_buildings_appClientId_idx" ON "propertyware_buildings"("appClientId");
ALTER TABLE "propertyware_buildings" ADD CONSTRAINT "propertyware_buildings_appClientId_fkey" FOREIGN KEY ("appClientId") REFERENCES "AppClient"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Row-level security as every organization's table has it.
ALTER TABLE "AppClient" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "AppClient"
  USING (
    current_setting('app.organization_id', true) = '*'
    OR "organizationId"::text = current_setting('app.organization_id', true)
  );
