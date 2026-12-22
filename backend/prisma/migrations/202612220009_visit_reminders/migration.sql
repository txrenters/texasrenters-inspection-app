-- Jobber's "Team reminder" of Edit visit, for a visit only this app has (the
-- office, 2026-12-22: "okay do it"). On the visit's own row of extras, which
-- already has its tenant policy: how many minutes before the start to remind
-- whoever is on it (null: no reminder), and the start it was last sent for,
-- so a visit moved to another hour is reminded of again and no start twice.
-- Kept here only: nothing is sent to Jobber.

ALTER TABLE "VisitExtras" ADD COLUMN "reminderMinutes" INTEGER;
ALTER TABLE "VisitExtras" ADD COLUMN "reminderSentFor" TIMESTAMP(3);

-- The sender's read, once a minute: only the visits that have a reminder.
CREATE INDEX "VisitExtras_reminder_idx" ON "VisitExtras"("inspectionId") WHERE "reminderMinutes" IS NOT NULL;
