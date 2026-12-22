-- A checklist filled in on a visit (the office, 2026-12-22, of what was still
-- missing beside Jobber: "okay do it make sure it is done"). One row a
-- checklist a visit: the answers as the window wrote them
-- (`ChecklistAnswer[]`: a line's place, its words, and what was answered),
-- and who saved it last. The same checklist on another visit has its own row.
-- Kept here only: nothing is sent to Jobber.

CREATE TABLE "VisitChecklistAnswers" (
  "inspectionId" UUID NOT NULL,
  "checklistId" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "answers" JSONB NOT NULL DEFAULT '[]',
  "savedById" UUID,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "VisitChecklistAnswers_pkey" PRIMARY KEY ("inspectionId", "checklistId")
);

CREATE INDEX "VisitChecklistAnswers_organizationId_idx" ON "VisitChecklistAnswers"("organizationId");

ALTER TABLE "VisitChecklistAnswers" ADD CONSTRAINT "VisitChecklistAnswers_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "VisitChecklistAnswers" ADD CONSTRAINT "VisitChecklistAnswers_inspectionId_fkey"
  FOREIGN KEY ("inspectionId") REFERENCES "Inspection"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- A checklist deleted takes its answers with it: there is no question left to read them against.
ALTER TABLE "VisitChecklistAnswers" ADD CONSTRAINT "VisitChecklistAnswers_checklistId_fkey"
  FOREIGN KEY ("checklistId") REFERENCES "Checklist"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "VisitChecklistAnswers" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "VisitChecklistAnswers"
  USING (
    current_setting('app.organization_id', true) = '*'
    OR "organizationId"::text = current_setting('app.organization_id', true)
  );
