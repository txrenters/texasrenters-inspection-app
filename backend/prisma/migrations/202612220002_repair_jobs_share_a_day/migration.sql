-- The same-day booking rule stands aside for every repair job, not only the
-- ones the maintenance app hands over (the office, 2026-12-22, refused a
-- second job at one address from the Schedule's New work window with "An
-- inspection of this type is already booked for that day": "doesnt matter if
-- the same, user can still assigned").
--
-- 202611190010 left out rows with source = 'WORK_ORDER'. A repair job made in
-- this app -- the New work window with "Send to Jobber" off, or the create
-- form -- is a MAINTENANCE or PEST_CONTROL visit with source MANUAL, so the
-- index still held it to one a property a day. Two repairs at one property on
-- one day are two jobs, whoever wrote them down; a double press of Save is
-- caught by the request's idempotency key, not by this index.
--
-- Same columns, same NULLS NOT DISTINCT, same SCHEDULED scope and the same
-- name; an inspection of the property keeps the guard it had.

DROP INDEX IF EXISTS "Inspection_scheduled_booking_key";
CREATE UNIQUE INDEX "Inspection_scheduled_booking_key"
    ON "Inspection" (
        "organizationId",
        "propertywareBuildingId",
        "propertywareUnitId",
        "inspectionType",
        "scheduledAt"
    )
    NULLS NOT DISTINCT
    WHERE status = 'SCHEDULED'
      AND "source" <> 'WORK_ORDER'
      AND "inspectionType" NOT IN ('MAINTENANCE', 'PEST_CONTROL');
