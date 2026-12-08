-- When a technician's app last opened or closed its live connection
-- (2026-12-09). The map's "App last open 9:47 AM" came from the API's memory
-- alone, so the next release turned it into "No position reported" for a phone
-- that had connected and not yet sent a status report. The time is kept in the
-- row the phone's report already has, one row a technician.
--
-- A phone can connect before it has ever reported, so the report and its time
-- may now be absent. Two rules keep the row honest: a report always comes with
-- the time it was received, and a row always holds something.
--
-- Additive: the existing rows all have a report and its time, and the release
-- before this one skips a row with no report before it reads its time.

ALTER TABLE "TechnicianPhoneStatus"
  ADD COLUMN "appSeenAt" TIMESTAMP(3),
  ALTER COLUMN "status" DROP NOT NULL,
  ALTER COLUMN "reportedAt" DROP NOT NULL;

ALTER TABLE "TechnicianPhoneStatus" ADD CONSTRAINT "TechnicianPhoneStatus_report_has_its_time"
  CHECK (("status" IS NULL) = ("reportedAt" IS NULL));

ALTER TABLE "TechnicianPhoneStatus" ADD CONSTRAINT "TechnicianPhoneStatus_holds_something"
  CHECK ("status" IS NOT NULL OR "appSeenAt" IS NOT NULL);
