-- The order a technician's Anytime visits are driven in on a day, as "Optimize
-- route" found it (the office, 2026-12-22: "lets use free ... or save in
-- database for saving once they request so that we will not do repeat
-- request"). One row a technician a day: the visits in order, and a key of
-- the stops it was worked out for, so asking again for the same stops reads
-- this row and works nothing out. The distance is the straight line, worked
-- out in this app: no map provider is asked.

CREATE TABLE "VisitRouteOrder" (
  "organizationId" UUID NOT NULL,
  "technicianId" UUID NOT NULL,
  "date" DATE NOT NULL,
  "inspectionIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "stopsKey" TEXT NOT NULL,
  "placed" INTEGER NOT NULL DEFAULT 0,
  "meters" INTEGER NOT NULL DEFAULT 0,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "VisitRouteOrder_pkey" PRIMARY KEY ("organizationId", "technicianId", "date")
);

CREATE INDEX "VisitRouteOrder_organizationId_date_idx" ON "VisitRouteOrder"("organizationId", "date");

ALTER TABLE "VisitRouteOrder" ADD CONSTRAINT "VisitRouteOrder_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "VisitRouteOrder" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "VisitRouteOrder"
  USING (
    current_setting('app.organization_id', true) = '*'
    OR "organizationId"::text = current_setting('app.organization_id', true)
  );
