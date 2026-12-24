-- The dates the office chose for its template's groups in the Rebuild dialog
-- (2026-12-24: "a calendar on the rebuild where we can manually click the dates
-- for the groups too if we have to"). Kept on the plan as `[{ groupId, date }]`,
-- as its crew and its template are, so a rebuild keeps the answer.
--
-- A day laid out on a date chosen that way is marked, so moving the plan's
-- start leaves it where it was put, as it does a day placed by hand. Every plan
-- and every day before this has no date chosen.

-- AlterTable
ALTER TABLE "TbpQuarterPlan" ADD COLUMN IF NOT EXISTS "groupDates" JSONB NOT NULL DEFAULT '[]';

-- AlterTable
ALTER TABLE "TbpQuarterPlanDay" ADD COLUMN IF NOT EXISTS "dateChosen" BOOLEAN NOT NULL DEFAULT false;
