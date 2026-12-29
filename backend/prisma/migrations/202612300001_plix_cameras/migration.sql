-- The office's Plix body cameras (2026-12-30: "we will integrate plix to our
-- console, the live update streaming and almost everything specially the time
-- too"). What each camera last said, the shifts seen to start and end between
-- two reads -- Plix keeps no history of them -- who watched one live, and
-- which technician each Plix person is, to set the hours beside the timesheet.
-- No position is kept: the office shares a technician's location only in
-- office hours, and a camera reports one at any hour.

CREATE TABLE "PlixReading" (
  "organizationId" UUID NOT NULL,
  "nextReadAt" TIMESTAMP(3) NOT NULL,
  "lastReadAt" TIMESTAMP(3),
  "problemCode" TEXT,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PlixReading_pkey" PRIMARY KEY ("organizationId")
);

CREATE TABLE "PlixCamera" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "plixDeviceId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "personId" TEXT,
  "personName" TEXT,
  "online" BOOLEAN,
  "shiftActive" BOOLEAN NOT NULL DEFAULT false,
  "isRecording" BOOLEAN NOT NULL DEFAULT false,
  "recordingSince" TIMESTAMP(3),
  "isCharging" BOOLEAN NOT NULL DEFAULT false,
  "batteryLevel" INTEGER,
  "lastSeenAt" TIMESTAMP(3),
  "readAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PlixCamera_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PlixCamera_organizationId_plixDeviceId_key" ON "PlixCamera"("organizationId", "plixDeviceId");

CREATE TABLE "PlixShift" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "cameraId" UUID NOT NULL,
  "personId" TEXT,
  "personName" TEXT,
  "startedAt" TIMESTAMP(3) NOT NULL,
  "startedAfter" TIMESTAMP(3),
  "lastOnAt" TIMESTAMP(3) NOT NULL,
  "endedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PlixShift_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PlixShift_ends_after_it_starts" CHECK ("endedAt" IS NULL OR "endedAt" >= "startedAt")
);

CREATE INDEX "PlixShift_organizationId_startedAt_idx" ON "PlixShift"("organizationId", "startedAt");
CREATE INDEX "PlixShift_cameraId_startedAt_idx" ON "PlixShift"("cameraId", "startedAt");
-- A camera is on one shift at a time, whatever two servers read at once.
CREATE UNIQUE INDEX "PlixShift_one_open_per_camera" ON "PlixShift"("cameraId") WHERE "endedAt" IS NULL;

CREATE TABLE "PlixLiveView" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "cameraId" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "plixSessionId" TEXT NOT NULL,
  "startedAt" TIMESTAMP(3) NOT NULL,
  "lastKeptAt" TIMESTAMP(3) NOT NULL,
  "confirmedAt" TIMESTAMP(3) NOT NULL,
  "endedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PlixLiveView_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "PlixLiveView_organizationId_startedAt_idx" ON "PlixLiveView"("organizationId", "startedAt");
CREATE INDEX "PlixLiveView_userId_endedAt_idx" ON "PlixLiveView"("userId", "endedAt");

CREATE TABLE "PlixTechnicianMatch" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "holderKey" TEXT NOT NULL,
  "technicianId" UUID NOT NULL,
  "matchedById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PlixTechnicianMatch_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PlixTechnicianMatch_organizationId_holderKey_key" ON "PlixTechnicianMatch"("organizationId", "holderKey");
CREATE INDEX "PlixTechnicianMatch_technicianId_idx" ON "PlixTechnicianMatch"("technicianId");

ALTER TABLE "PlixReading" ADD CONSTRAINT "PlixReading_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PlixCamera" ADD CONSTRAINT "PlixCamera_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PlixShift" ADD CONSTRAINT "PlixShift_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PlixLiveView" ADD CONSTRAINT "PlixLiveView_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PlixShift" ADD CONSTRAINT "PlixShift_cameraId_fkey"
  FOREIGN KEY ("cameraId") REFERENCES "PlixCamera"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PlixLiveView" ADD CONSTRAINT "PlixLiveView_cameraId_fkey"
  FOREIGN KEY ("cameraId") REFERENCES "PlixCamera"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "PlixTechnicianMatch" ADD CONSTRAINT "PlixTechnicianMatch_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PlixTechnicianMatch" ADD CONSTRAINT "PlixTechnicianMatch_technicianId_fkey"
  FOREIGN KEY ("technicianId") REFERENCES "UserProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "PlixReading" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "PlixReading"
  USING (
    current_setting('app.organization_id', true) = '*'
    OR "organizationId"::text = current_setting('app.organization_id', true)
  );

ALTER TABLE "PlixCamera" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "PlixCamera"
  USING (
    current_setting('app.organization_id', true) = '*'
    OR "organizationId"::text = current_setting('app.organization_id', true)
  );

ALTER TABLE "PlixShift" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "PlixShift"
  USING (
    current_setting('app.organization_id', true) = '*'
    OR "organizationId"::text = current_setting('app.organization_id', true)
  );

ALTER TABLE "PlixLiveView" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "PlixLiveView"
  USING (
    current_setting('app.organization_id', true) = '*'
    OR "organizationId"::text = current_setting('app.organization_id', true)
  );

ALTER TABLE "PlixTechnicianMatch" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "PlixTechnicianMatch"
  USING (
    current_setting('app.organization_id', true) = '*'
    OR "organizationId"::text = current_setting('app.organization_id', true)
  );
