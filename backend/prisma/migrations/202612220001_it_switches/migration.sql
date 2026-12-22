-- IT tools > Switches (the office, 2026-12-22: "can we have toggle button on
-- for switching on ... put it in it tools"). One row an organization, one
-- column a switch, each off until somebody with IT tools turns it on. No row:
-- every switch is off.

CREATE TABLE "ItSwitches" (
  "organizationId" UUID NOT NULL,
  "appVisitScheduleLater" BOOLEAN NOT NULL DEFAULT false,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ItSwitches_pkey" PRIMARY KEY ("organizationId")
);

ALTER TABLE "ItSwitches" ADD CONSTRAINT "ItSwitches_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
