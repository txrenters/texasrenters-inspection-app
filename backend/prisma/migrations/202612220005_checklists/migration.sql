-- The office's own checklists (the office, 2026-12-22, with Jobber's Settings
-- > Checklists on screen: "can we have this feature in our app?"). A name,
-- whether it goes on every new job made in this app, and what it asks, as the
-- editor writes it (`ChecklistItem[]`). `VisitExtras.checklists` (202612220003)
-- holds the ids of the ones on a visit; one deleted here is simply no longer
-- read on a visit, so no foreign key ties the two.

CREATE TABLE "Checklist" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "autoAttachJobs" BOOLEAN NOT NULL DEFAULT false,
  "items" JSONB NOT NULL DEFAULT '[]',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Checklist_pkey" PRIMARY KEY ("id")
);

-- One of a name an organization, whatever its capitals.
CREATE UNIQUE INDEX "Checklist_organizationId_name_key" ON "Checklist"("organizationId", lower("name"));

ALTER TABLE "Checklist" ADD CONSTRAINT "Checklist_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Checklist" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "Checklist"
  USING (
    current_setting('app.organization_id', true) = '*'
    OR "organizationId"::text = current_setting('app.organization_id', true)
  );
