-- The notes on a work order's Jobber job, as last read (the office,
-- 2026-12-18, with work order 45022: its Jobber job carried "Job completed"
-- and the work order still waited in Unscheduled, "No Jobber job"). The reader
-- that asks whether a waiting work order's notes say the work was done reads
-- these beside the maintenance app's, and keeps them here so a later hand-off
-- is read with them too: [{ "message": "...", "createdAt": "..." }].

ALTER TABLE "WorkOrderDoneReading"
  ADD COLUMN "jobberNotes" JSONB;
