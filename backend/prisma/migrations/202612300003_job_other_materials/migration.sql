-- What a technician used on a job that was not on the truck (the office,
-- 2026-12-29: "why technician cannot input any materials, why it needs to be
-- search, if the item is not ont truck at least they can record it"). The
-- phone's Materials screen takes items off a truck's stock, so it offers only
-- what a truck holds; a part bought on the way had nowhere to be written.
--
-- One row an item: its name as typed, how many, and a note. The id is made by
-- the phone, so an item sent twice is kept once. Nothing here is stock: no
-- truck's count is touched. Never sent to Jobber.

CREATE TABLE "JobOtherMaterial" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "inspectionId" UUID NOT NULL,
  "technicianId" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "quantity" DECIMAL(8,2) NOT NULL,
  "note" TEXT NOT NULL DEFAULT '',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "JobOtherMaterial_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "JobOtherMaterial_quantity_check" CHECK ("quantity" > 0 AND "quantity" <= 9999),
  CONSTRAINT "JobOtherMaterial_name_check" CHECK (char_length("name") BETWEEN 1 AND 120)
);

CREATE INDEX "JobOtherMaterial_inspectionId_createdAt_idx" ON "JobOtherMaterial"("inspectionId", "createdAt");
CREATE INDEX "JobOtherMaterial_organizationId_idx" ON "JobOtherMaterial"("organizationId");

ALTER TABLE "JobOtherMaterial" ADD CONSTRAINT "JobOtherMaterial_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "JobOtherMaterial" ADD CONSTRAINT "JobOtherMaterial_inspectionId_fkey"
  FOREIGN KEY ("inspectionId") REFERENCES "Inspection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "JobOtherMaterial" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "JobOtherMaterial"
  USING (
    current_setting('app.organization_id', true) = '*'
    OR "organizationId"::text = current_setting('app.organization_id', true)
  );
