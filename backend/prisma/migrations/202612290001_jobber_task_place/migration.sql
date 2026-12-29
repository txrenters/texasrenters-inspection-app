-- Where one of Jobber's tasks is, for the Schedule's map (the office,
-- 2026-12-29, with a "Pick up Materials" task at a Home Depot: "when i
-- highlight in jobber it shows the address of the home depot ... in inspection
-- not"). A task's address is Jobber's, and is not a property here, so nothing
-- could pin it. The address is looked up once, by a free geocoder, and its
-- answer kept on the task: "placeAddress" is the address that answer is for,
-- so a task whose address changes in Jobber is looked up again, and one found
-- nowhere ("placeLatitude" null, "placeCheckedAt" set) is not asked about on
-- every run. Nullable, with no default: a task not looked up yet has none.

ALTER TABLE "JobberTask"
  ADD COLUMN "placeAddress" TEXT,
  ADD COLUMN "placeLatitude" DECIMAL(9,6),
  ADD COLUMN "placeLongitude" DECIMAL(9,6),
  ADD COLUMN "placeCheckedAt" TIMESTAMP(3);
