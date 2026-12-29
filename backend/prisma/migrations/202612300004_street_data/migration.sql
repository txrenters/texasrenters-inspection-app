-- The streets of the counties the office works in, each with the house numbers
-- along it, for the Address box of "New address or client" (the office,
-- 2026-12-29: "can you webscrape all streets and location city in houston" --
-- "it is like we are creating a client for that address (which is from
-- database)"). Suggestions come from here, so a real address is picked rather
-- than typed, and a new address has a place on the map without asking anybody.
--
-- Reference data, the same for every organization, so there is no
-- "organizationId" and no row-level policy: nothing in it is anybody's.
-- Filled by the application (StreetDataService), not by this migration:
--   "StreetRange" from the US Census Bureau's TIGER/Line address ranges,
--     which are public domain -- one row a side of a street segment;
--   "ZipCity" from GeoNames' postal codes (CC BY 4.0, geonames.org).
-- "StreetDataLoad" says which county was read, and when.
--
-- Existing addresses and properties are not touched by any of this.

CREATE TABLE "StreetRange" (
  "id" BIGSERIAL NOT NULL,
  "countyFips" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "baseKey" TEXT NOT NULL,
  "low" INTEGER NOT NULL,
  "high" INTEGER NOT NULL,
  "parity" TEXT NOT NULL,
  "zip" TEXT NOT NULL,
  "lowLatitude" DECIMAL(9,6) NOT NULL,
  "lowLongitude" DECIMAL(9,6) NOT NULL,
  "highLatitude" DECIMAL(9,6) NOT NULL,
  "highLongitude" DECIMAL(9,6) NOT NULL,
  CONSTRAINT "StreetRange_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "StreetRange_range_check" CHECK ("low" <= "high"),
  CONSTRAINT "StreetRange_parity_check" CHECK ("parity" IN ('E', 'O', 'B'))
);

-- Found by the start of the street's name and a house number inside the range.
CREATE INDEX "StreetRange_baseKey_low_high_idx" ON "StreetRange"("baseKey" text_pattern_ops, "low", "high");
CREATE INDEX "StreetRange_countyFips_idx" ON "StreetRange"("countyFips");

CREATE TABLE "ZipCity" (
  "zip" TEXT NOT NULL,
  "city" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  CONSTRAINT "ZipCity_pkey" PRIMARY KEY ("zip")
);

CREATE TABLE "StreetDataLoad" (
  "countyFips" TEXT NOT NULL,
  "rows" INTEGER NOT NULL,
  "vintage" TEXT NOT NULL,
  "loadedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "StreetDataLoad_pkey" PRIMARY KEY ("countyFips")
);
