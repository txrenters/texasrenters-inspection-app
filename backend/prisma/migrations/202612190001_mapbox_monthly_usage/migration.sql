-- What this deployment has asked Mapbox for in each calendar month (the office,
-- 2026-12-18: "add monthly cap on the mapbox so we will not go beyond 20$").
-- Mapbox has no spending cap of its own, and the daily ceilings are held in
-- memory, so a month of full days -- or a day of releases -- could still bill.
--
-- No "organizationId" and no row-level security: the Mapbox account is the
-- deployment's, one for every organization in it, and a row is only a count.

CREATE TABLE "MapboxMonthlyUsage" (
    "month" TEXT NOT NULL,
    "metric" TEXT NOT NULL,
    "used" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MapboxMonthlyUsage_pkey" PRIMARY KEY ("month", "metric")
);

-- December had begun before anything counted it. These are the account's own
-- figures for 1-18 December, read from Mapbox's Statistics page that day, so
-- the month's cap covers the whole month rather than what is left of it.
INSERT INTO "MapboxMonthlyUsage" ("month", "metric", "used") VALUES
    ('2026-12', 'matrix', 4006),
    ('2026-12', 'directions', 423),
    ('2026-12', 'map-loads', 485);
