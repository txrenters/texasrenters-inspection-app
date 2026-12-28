-- What a technician writes and photographs on a work order's visit while it
-- runs (the office, 2026-12-28: "when technician press the start visit the ui
-- changed, there is note and submit photos feature, while doing the job, also
-- add a photo for after job"). One row an entry, as Jobber keeps a visit's
-- notes, and one row a photograph on it. The entry's id is the phone's own, so
-- one sent twice is kept once. Kept here only: nothing is sent to Jobber.

CREATE TABLE "VisitNote" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "inspectionId" UUID NOT NULL,
  "technicianId" UUID NOT NULL,
  "text" TEXT NOT NULL DEFAULT '',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "VisitNote_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "VisitNote_inspectionId_createdAt_idx" ON "VisitNote"("inspectionId", "createdAt");
CREATE INDEX "VisitNote_organizationId_idx" ON "VisitNote"("organizationId");

ALTER TABLE "VisitNote" ADD CONSTRAINT "VisitNote_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "VisitNote" ADD CONSTRAINT "VisitNote_inspectionId_fkey"
  FOREIGN KEY ("inspectionId") REFERENCES "Inspection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "VisitNotePhoto" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "inspectionId" UUID NOT NULL,
  "noteId" UUID NOT NULL,
  "stage" TEXT NOT NULL,
  "storageKey" TEXT NOT NULL,
  "mimeType" TEXT NOT NULL,
  "sizeBytes" INTEGER NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "takenById" UUID NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "VisitNotePhoto_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "VisitNotePhoto_stage_check" CHECK ("stage" IN ('BEFORE', 'DURING', 'AFTER'))
);

CREATE UNIQUE INDEX "VisitNotePhoto_storageKey_key" ON "VisitNotePhoto"("storageKey");
-- The phone's key, once a visit: the same photograph sent twice is one row.
CREATE UNIQUE INDEX "VisitNotePhoto_inspectionId_idempotencyKey_key" ON "VisitNotePhoto"("inspectionId", "idempotencyKey");
CREATE INDEX "VisitNotePhoto_noteId_idx" ON "VisitNotePhoto"("noteId");
CREATE INDEX "VisitNotePhoto_organizationId_idx" ON "VisitNotePhoto"("organizationId");

ALTER TABLE "VisitNotePhoto" ADD CONSTRAINT "VisitNotePhoto_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "VisitNotePhoto" ADD CONSTRAINT "VisitNotePhoto_inspectionId_fkey"
  FOREIGN KEY ("inspectionId") REFERENCES "Inspection"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "VisitNotePhoto" ADD CONSTRAINT "VisitNotePhoto_noteId_fkey"
  FOREIGN KEY ("noteId") REFERENCES "VisitNote"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "VisitNote" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "VisitNote"
  USING (
    current_setting('app.organization_id', true) = '*'
    OR "organizationId"::text = current_setting('app.organization_id', true)
  );

ALTER TABLE "VisitNotePhoto" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "VisitNotePhoto"
  USING (
    current_setting('app.organization_id', true) = '*'
    OR "organizationId"::text = current_setting('app.organization_id', true)
  );
