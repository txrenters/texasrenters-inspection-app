-- Where a task on the Schedule is (2026-12-03): the property, and its address
-- as it read when the task was saved. Both optional; an event has neither.

ALTER TABLE "ScheduleItem"
  ADD COLUMN "propertywareBuildingId" UUID,
  ADD COLUMN "address" TEXT;

ALTER TABLE "ScheduleItem" ADD CONSTRAINT "ScheduleItem_propertywareBuildingId_fkey"
  FOREIGN KEY ("propertywareBuildingId") REFERENCES "propertyware_buildings"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- An event is for everyone and is nowhere in particular.
ALTER TABLE "ScheduleItem" ADD CONSTRAINT "ScheduleItem_event_has_no_address"
  CHECK ("kind" <> 'EVENT' OR ("propertywareBuildingId" IS NULL AND "address" IS NULL));
