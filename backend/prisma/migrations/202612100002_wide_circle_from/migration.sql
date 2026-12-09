-- The first day of the 30 m / 40 m circle (the office, 2026-12-10: "use 30/40
-- for the circle", and "Only from the deploy"). Set to the day, in Texas, this
-- migration runs: days before it keep the 20 m / 30 m circle they were read
-- with, so reading one again never moves hours that may have been paid. An
-- organisation made later has none, and only ever had 30/40.
ALTER TABLE "Organization" ADD COLUMN "wideCircleFrom" DATE;
UPDATE "Organization" SET "wideCircleFrom" = (now() AT TIME ZONE 'America/Chicago')::date;
