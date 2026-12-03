-- One technician at a time on a job (2026-12-03).
--
-- Nothing in the database said an inspection has at most one current
-- assignment, and the Jobber sync checks for one and then inserts: two passes
-- over one visit in the same second (a webhook and the five-minute sweep) each
-- added one. A move-in carried two current rows for the same technician from
-- the day it was imported.
--
-- Nobody saw it until the office reassigned that job. Reassign ended one of
-- the two rows and added the new technician, so two people were current. The
-- reads that take "the" current row then disagreed: the inspection page named
-- the new technician, while the Schedule, the push to Jobber and Reassign
-- itself read the stale row. Jobber kept the old technician, and reassigning
-- the job back was refused as "the same technician".
--
-- 1. Every inspection with more than one current row keeps the newest -- the
--    last decision anyone made -- and the others are ended, with a reason that
--    says why, so they can be found again.
-- 2. A partial unique index then refuses a second current row. A pass that
--    loses the race now fails its insert instead of adding a second technician
--    (the sync treats that as the other pass having assigned it).

WITH ranked AS (
  SELECT "id",
         row_number() OVER (
           PARTITION BY "inspectionId"
           ORDER BY "assignedAt" DESC, "createdAt" DESC, "id" DESC
         ) AS "rank"
    FROM "InspectionAssignment"
   WHERE "isCurrent"
)
UPDATE "InspectionAssignment" AS a
   SET "isCurrent" = false,
       "status" = 'UNASSIGNED',
       "endedAt" = now(),
       "reason" = 'Closed as a second current assignment of the same job: one technician at a time (migration 202612030002).',
       "updatedAt" = now()
  FROM ranked
 WHERE a."id" = ranked."id"
   AND ranked."rank" > 1;

CREATE UNIQUE INDEX "InspectionAssignment_one_current_key"
    ON "InspectionAssignment" ("inspectionId")
 WHERE "isCurrent";
