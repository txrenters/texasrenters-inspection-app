-- Time and expenses entered on a Jobber job's page in this app (the office,
-- 2026-12-10, with Jobber's "Add Time Entry" and "Add Expense": "the other two
-- here on app in our database"). Kept here only: nothing is sent to Jobber.
-- A time entry is not on the Timesheet, which is GPS-tracked time.

CREATE TABLE "JobTimeEntry" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "jobberJobId" TEXT NOT NULL,
  "personId" UUID NOT NULL,
  "workDate" DATE NOT NULL,
  "startTime" TEXT,
  "endTime" TEXT,
  "minutes" INTEGER NOT NULL,
  "costPerHourCents" INTEGER NOT NULL,
  "jobberVisitId" TEXT,
  "note" TEXT,
  "createdById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "JobTimeEntry_pkey" PRIMARY KEY ("id"),
  -- At most a day; a longer stretch is two entries.
  CONSTRAINT "JobTimeEntry_minutes_check" CHECK ("minutes" BETWEEN 1 AND 1440),
  CONSTRAINT "JobTimeEntry_cost_check" CHECK ("costPerHourCents" BETWEEN 0 AND 10000000),
  CONSTRAINT "JobTimeEntry_start_check" CHECK ("startTime" IS NULL OR "startTime" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  CONSTRAINT "JobTimeEntry_end_check" CHECK ("endTime" IS NULL OR ("startTime" IS NOT NULL AND "endTime" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "endTime" > "startTime"))
);

CREATE INDEX "JobTimeEntry_organizationId_jobberJobId_idx" ON "JobTimeEntry"("organizationId", "jobberJobId");

ALTER TABLE "JobTimeEntry" ADD CONSTRAINT "JobTimeEntry_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "JobTimeEntry" ADD CONSTRAINT "JobTimeEntry_personId_fkey"
  FOREIGN KEY ("personId") REFERENCES "UserProfile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "JobTimeEntry" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "JobTimeEntry"
  USING (
    current_setting('app.organization_id', true) = '*'
    OR "organizationId"::text = current_setting('app.organization_id', true)
  );

CREATE TABLE "JobExpense" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "jobberJobId" TEXT NOT NULL,
  "spentOn" DATE NOT NULL,
  "itemName" TEXT NOT NULL,
  "description" TEXT,
  "totalCents" INTEGER NOT NULL,
  "accountingCode" TEXT,
  "reimburseToId" UUID,
  "receiptFileName" TEXT,
  "receiptContentType" TEXT,
  "receiptSizeBytes" INTEGER,
  "receiptStorageKey" TEXT,
  "createdById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "JobExpense_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "JobExpense_item_check" CHECK (length(btrim("itemName")) > 0),
  CONSTRAINT "JobExpense_total_check" CHECK ("totalCents" BETWEEN 0 AND 1000000000),
  -- A receipt is all four or none.
  CONSTRAINT "JobExpense_receipt_check" CHECK (
    ("receiptStorageKey" IS NULL) = ("receiptFileName" IS NULL)
    AND ("receiptStorageKey" IS NULL) = ("receiptContentType" IS NULL)
    AND ("receiptStorageKey" IS NULL) = ("receiptSizeBytes" IS NULL)
  )
);

CREATE INDEX "JobExpense_organizationId_jobberJobId_idx" ON "JobExpense"("organizationId", "jobberJobId");

ALTER TABLE "JobExpense" ADD CONSTRAINT "JobExpense_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "JobExpense" ADD CONSTRAINT "JobExpense_reimburseToId_fkey"
  FOREIGN KEY ("reimburseToId") REFERENCES "UserProfile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "JobExpense" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "JobExpense"
  USING (
    current_setting('app.organization_id', true) = '*'
    OR "organizationId"::text = current_setting('app.organization_id', true)
  );
