-- The office removes or replaces a room's video (2026-12-15: "remove and
-- replace photos or videos on the job reports"). Nothing is deleted: the row,
-- its Cloudflare Stream video and its transcript, analysis and findings stay,
-- and a removed recording is left out of what the console, the reports and the
-- AI pipeline read. A replacement is an office upload naming the recording it
-- replaces, which is taken off once the replacement is ready.

ALTER TABLE "InspectionMedia" ADD COLUMN "removedAt" TIMESTAMP(3);
ALTER TABLE "InspectionMedia" ADD COLUMN "removedById" UUID;
ALTER TABLE "InspectionMedia" ADD COLUMN "removedReason" TEXT;
ALTER TABLE "InspectionMedia" ADD COLUMN "replacedByMediaId" UUID;
ALTER TABLE "InspectionMedia" ADD COLUMN "replacesMediaId" UUID;
ALTER TABLE "InspectionMedia" ADD COLUMN "replaceReason" TEXT;

ALTER TABLE "InspectionMedia" ADD CONSTRAINT "InspectionMedia_removed_has_reason"
  CHECK ("removedAt" IS NULL OR ("removedReason" IS NOT NULL AND char_length("removedReason") > 0));

-- The day's office replacements, counted for their ceiling.
CREATE INDEX "InspectionMedia_organizationId_replacesMediaId_createdAt_idx"
  ON "InspectionMedia"("organizationId", "replacesMediaId", "createdAt");
