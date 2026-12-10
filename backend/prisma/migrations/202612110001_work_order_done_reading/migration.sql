-- A waiting work order's notes and messages summary, read for whether the work
-- was reported done (the office, 2026-12-10, with work order 44871: "Job is
-- complete." in a vendor's note while the maintenance app still had it "Open /
-- Scheduled"). One row per visit; the hash of the text read stops a re-send
-- being read again. DONE keeps it out of Unscheduled and the matcher until
-- somebody says "Not done", which holds for the sentence they set aside.

CREATE TYPE "WorkOrderDoneOutcome" AS ENUM ('DONE', 'NOT_DONE', 'AI_FAILED', 'DAILY_LIMIT');

CREATE TABLE "WorkOrderDoneReading" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "inspectionId" UUID NOT NULL,
  "inputHash" TEXT NOT NULL,
  "promptVersion" TEXT NOT NULL,
  "outcome" "WorkOrderDoneOutcome" NOT NULL,
  "quote" TEXT,
  "quoteSource" TEXT,
  "saidOn" TIMESTAMP(3),
  "dismissedAt" TIMESTAMP(3),
  "dismissedById" UUID,
  "dismissedQuote" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "WorkOrderDoneReading_pkey" PRIMARY KEY ("id"),
  -- A DONE reading always says which sentence, and only a DONE one does.
  CONSTRAINT "WorkOrderDoneReading_quote_check" CHECK (("outcome" = 'DONE') = ("quote" IS NOT NULL AND "quoteSource" IS NOT NULL)),
  CONSTRAINT "WorkOrderDoneReading_source_check" CHECK ("quoteSource" IS NULL OR "quoteSource" IN ('NOTE', 'MESSAGES')),
  -- Set aside by somebody, about one sentence.
  CONSTRAINT "WorkOrderDoneReading_dismissed_check" CHECK (("dismissedAt" IS NULL) = ("dismissedQuote" IS NULL))
);

CREATE UNIQUE INDEX "WorkOrderDoneReading_inspectionId_key" ON "WorkOrderDoneReading"("inspectionId");
CREATE INDEX "WorkOrderDoneReading_organizationId_outcome_idx" ON "WorkOrderDoneReading"("organizationId", "outcome");

ALTER TABLE "WorkOrderDoneReading" ADD CONSTRAINT "WorkOrderDoneReading_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "WorkOrderDoneReading" ADD CONSTRAINT "WorkOrderDoneReading_inspectionId_fkey"
  FOREIGN KEY ("inspectionId") REFERENCES "Inspection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "WorkOrderDoneReading" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "WorkOrderDoneReading"
  USING (
    current_setting('app.organization_id', true) = '*'
    OR "organizationId"::text = current_setting('app.organization_id', true)
  );
