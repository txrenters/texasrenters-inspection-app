-- The office corrects what a report says without touching the visit (2026-12-15:
-- "we should also be able to change the date, change the job title"). Both are
-- this app's own: the Jobber sync never writes them, so a correction outlives
-- the next sync, and the Jobber visit and the timesheet keep the day it was
-- walked. Null prints what it always printed.

ALTER TABLE "Inspection" ADD COLUMN "reportTitle" TEXT;
ALTER TABLE "Inspection" ADD COLUMN "reportDate" DATE;

ALTER TABLE "Inspection" ADD CONSTRAINT "Inspection_reportTitle_length"
  CHECK ("reportTitle" IS NULL OR char_length("reportTitle") BETWEEN 1 AND 200);
