-- A work order's visit clock, as the technician pressed it (the office,
-- 2026-12-21: "can we add pause in time?" and "can we able to fetch the data
-- of the tech once they start start timing?"). One row a press -- START,
-- PAUSE, RESUME or COMPLETE -- with the server's time and, where the phone had
-- one to give, where the technician was. A visit's working time is its start
-- to its end less what lies between each PAUSE and the RESUME after it.

CREATE TABLE "VisitClockEvent" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "inspectionId" UUID NOT NULL,
  "technicianId" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "at" TIMESTAMP(3) NOT NULL,
  "latitude" DECIMAL(9,6),
  "longitude" DECIMAL(9,6),
  "accuracyMeters" INTEGER,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "VisitClockEvent_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "VisitClockEvent_kind_known" CHECK ("kind" IN ('START', 'PAUSE', 'RESUME', 'COMPLETE')),
  -- A place is both numbers or neither.
  CONSTRAINT "VisitClockEvent_place_whole" CHECK (("latitude" IS NULL) = ("longitude" IS NULL))
);

CREATE INDEX "VisitClockEvent_inspectionId_at_idx" ON "VisitClockEvent"("inspectionId", "at");
CREATE INDEX "VisitClockEvent_organizationId_at_idx" ON "VisitClockEvent"("organizationId", "at");

ALTER TABLE "VisitClockEvent" ADD CONSTRAINT "VisitClockEvent_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "VisitClockEvent" ADD CONSTRAINT "VisitClockEvent_inspectionId_fkey"
  FOREIGN KEY ("inspectionId") REFERENCES "Inspection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "VisitClockEvent" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "VisitClockEvent"
  USING (
    current_setting('app.organization_id', true) = '*'
    OR "organizationId"::text = current_setting('app.organization_id', true)
  );
