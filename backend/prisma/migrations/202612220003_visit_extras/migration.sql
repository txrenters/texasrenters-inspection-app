-- The checklists and line items of a visit only this app has (the office,
-- 2026-12-22, with Jobber's Edit visit beside ours: "can we also add
-- checklists and line items? this one is for in app test only"). One row a
-- visit, written whole by its Edit visit window: the checklists attached, by
-- name, and the line items as the window shows them (name, description,
-- quantity, unit price in cents). Kept here only: nothing is sent to Jobber
-- and no invoice reads it.

CREATE TABLE "VisitExtras" (
  "inspectionId" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "checklists" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "lineItems" JSONB NOT NULL DEFAULT '[]',
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "VisitExtras_pkey" PRIMARY KEY ("inspectionId")
);

CREATE INDEX "VisitExtras_organizationId_idx" ON "VisitExtras"("organizationId");

ALTER TABLE "VisitExtras" ADD CONSTRAINT "VisitExtras_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "VisitExtras" ADD CONSTRAINT "VisitExtras_inspectionId_fkey"
  FOREIGN KEY ("inspectionId") REFERENCES "Inspection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "VisitExtras" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "VisitExtras"
  USING (
    current_setting('app.organization_id', true) = '*'
    OR "organizationId"::text = current_setting('app.organization_id', true)
  );
