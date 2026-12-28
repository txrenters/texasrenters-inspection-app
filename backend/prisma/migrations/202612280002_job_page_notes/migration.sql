-- A note the office leaves on a Jobber job's page in this app (the office,
-- 2026-12-28, with Jobber's Notes card: "can we add a note add icon here the
-- same as jobber?"), and the photographs and PDFs attached to it. The job is
-- Jobber's, named by Jobber's id, as a time entry and an expense added on the
-- same page are. Kept here only: nothing is sent to Jobber.

CREATE TABLE "JobPageNote" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "jobberJobId" TEXT NOT NULL,
  "text" TEXT NOT NULL,
  "authorId" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "editedAt" TIMESTAMP(3),
  CONSTRAINT "JobPageNote_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "JobPageNote_organizationId_jobberJobId_createdAt_idx" ON "JobPageNote"("organizationId", "jobberJobId", "createdAt");

ALTER TABLE "JobPageNote" ADD CONSTRAINT "JobPageNote_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "JobPageNoteFile" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "noteId" UUID NOT NULL,
  "fileName" TEXT NOT NULL,
  "contentType" TEXT NOT NULL,
  "sizeBytes" INTEGER NOT NULL,
  "storageKey" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "JobPageNoteFile_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "JobPageNoteFile_storageKey_key" ON "JobPageNoteFile"("storageKey");
CREATE INDEX "JobPageNoteFile_noteId_idx" ON "JobPageNoteFile"("noteId");
CREATE INDEX "JobPageNoteFile_organizationId_idx" ON "JobPageNoteFile"("organizationId");

ALTER TABLE "JobPageNoteFile" ADD CONSTRAINT "JobPageNoteFile_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "JobPageNoteFile" ADD CONSTRAINT "JobPageNoteFile_noteId_fkey"
  FOREIGN KEY ("noteId") REFERENCES "JobPageNote"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "JobPageNote" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "JobPageNote"
  USING (
    current_setting('app.organization_id', true) = '*'
    OR "organizationId"::text = current_setting('app.organization_id', true)
  );

ALTER TABLE "JobPageNoteFile" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "JobPageNoteFile"
  USING (
    current_setting('app.organization_id', true) = '*'
    OR "organizationId"::text = current_setting('app.organization_id', true)
  );
