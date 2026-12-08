-- What a technician's phone last said about how it records location
-- (2026-12-08): one row a technician, replaced by each report. The API kept
-- this in memory alone, so every restart left the map with nothing to say
-- about anybody's phone, and it never knew when an app was last open.
-- Additive: nothing reads it until a phone has reported.

CREATE TABLE "TechnicianPhoneStatus" (
  "organizationId" UUID NOT NULL,
  "technicianId" UUID NOT NULL,
  "status" JSONB NOT NULL,
  "reportedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "TechnicianPhoneStatus_pkey" PRIMARY KEY ("organizationId", "technicianId"),
  CONSTRAINT "TechnicianPhoneStatus_status" CHECK (jsonb_typeof("status") = 'object')
);

ALTER TABLE "TechnicianPhoneStatus" ADD CONSTRAINT "TechnicianPhoneStatus_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "TechnicianPhoneStatus" ADD CONSTRAINT "TechnicianPhoneStatus_technicianId_fkey"
  FOREIGN KEY ("technicianId") REFERENCES "UserProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "TechnicianPhoneStatus" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "TechnicianPhoneStatus"
  USING (
    current_setting('app.organization_id', true) = '*'
    OR "organizationId"::text = current_setting('app.organization_id', true)
  );
