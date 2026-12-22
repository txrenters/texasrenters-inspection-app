-- Jobber's "Schedule later", for a visit only this app has (the office,
-- 2026-12-22, with Jobber's Edit visit beside ours: "when i click unscheduled
-- later, it should not take off the assign technician"). A visit here always
-- has a day, so this says the day is not meant: the visit is left off the
-- calendar and listed in Unscheduled, with whoever is on it still on it,
-- until it is given a day or an hour again. On the visit's own row of
-- extras, which already has its tenant policy. Nothing is sent to Jobber.

ALTER TABLE "VisitExtras" ADD COLUMN "scheduleLater" BOOLEAN NOT NULL DEFAULT false;

-- The Unscheduled list's read: only the visits set aside.
CREATE INDEX "VisitExtras_scheduleLater_idx" ON "VisitExtras"("organizationId") WHERE "scheduleLater";

-- A visit given a day, an hour or a person again is scheduled: the mark comes
-- off by itself, whichever window or job did it, so no visit stays hidden
-- from the calendar it was just put on. Two triggers, each one indexed
-- update of the visit's own row that touches nothing when it is not marked
-- (which is every visit but a few). They never raise: with no row to change
-- they change none.
-- One function a table: a row of one has no column of the other's to name.
CREATE FUNCTION "Inspection_scheduled_again"() RETURNS trigger AS $$
BEGIN
  UPDATE "VisitExtras" SET "scheduleLater" = false WHERE "inspectionId" = NEW."id" AND "scheduleLater";
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE FUNCTION "InspectionAssignment_scheduled_again"() RETURNS trigger AS $$
BEGIN
  UPDATE "VisitExtras" SET "scheduleLater" = false WHERE "inspectionId" = NEW."inspectionId" AND "scheduleLater";
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "Inspection_scheduled_again"
    AFTER UPDATE OF "scheduledAt", "scheduledStartAt", "scheduledEndAt" ON "Inspection"
    FOR EACH ROW WHEN (
      OLD."scheduledAt" IS DISTINCT FROM NEW."scheduledAt"
      OR OLD."scheduledStartAt" IS DISTINCT FROM NEW."scheduledStartAt"
      OR OLD."scheduledEndAt" IS DISTINCT FROM NEW."scheduledEndAt"
    )
    EXECUTE FUNCTION "Inspection_scheduled_again"();

CREATE TRIGGER "InspectionAssignment_scheduled_again"
    AFTER INSERT ON "InspectionAssignment"
    FOR EACH ROW EXECUTE FUNCTION "InspectionAssignment_scheduled_again"();
