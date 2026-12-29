-- "Properties & addresses" (the office, 2026-12-30): what an address made in
-- this app is -- a store, an office, or something else. Only those rows have
-- one ("sourceSystem" 'client'); a home from Propertyware, or a demo one, is
-- never given a kind, and the CHECK holds both.

ALTER TABLE "propertyware_buildings" ADD COLUMN "placeKind" TEXT;

-- The addresses already made: told from their names as a new one is
-- (`detectPlaceKind` in shared), once. One named by its street says nothing.
-- "Edit" in the list changes any this got wrong.
UPDATE "propertyware_buildings"
SET "placeKind" = CASE
  WHEN lower("name") = lower(coalesce("addressLine1", '')) THEN 'OTHER'
  WHEN "name" ~* '\m(home depot|lowe[''’]?s|ace hardware|harbor freight|sherwin.williams|office ?depot|office ?max|walmart|costco)\M' THEN 'STORE'
  WHEN "name" ~* '\m(offices?|headquarters|hq|leasing|realty|property management)\M' AND "name" !~* '\mpost office\M' THEN 'OFFICE'
  WHEN "name" ~* '\m(stores?|supply|supplies|hardware|lumber|paints?|depot|appliances?|warehouse|wholesale|nursery)\M' THEN 'STORE'
  ELSE 'OTHER'
END
WHERE "sourceSystem" = 'client';

ALTER TABLE "propertyware_buildings" ADD CONSTRAINT "propertyware_buildings_placeKind_check"
  CHECK ("placeKind" IS NULL OR ("sourceSystem" = 'client' AND "placeKind" IN ('STORE', 'OFFICE', 'OTHER')));
