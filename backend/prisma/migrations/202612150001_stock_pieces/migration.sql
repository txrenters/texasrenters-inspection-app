-- A sticker for every piece (the office, 2026-12-15): "each of those filter has
-- it's unique identification ... we scan to take out". Each printed label names
-- one piece of an item, and a technician's scan takes out exactly that piece,
-- once. A slip line keeps the pieces scanned for it.

ALTER TABLE "StockSlipLine" ADD COLUMN "pieces" INTEGER[] DEFAULT ARRAY[]::INTEGER[];

CREATE TABLE "StockPiece" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "itemId" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "takenLineId" UUID,
    "createdById" UUID,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StockPiece_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "StockPiece_number_positive" CHECK ("number" > 0)
);

CREATE UNIQUE INDEX "StockPiece_organizationId_number_key" ON "StockPiece"("organizationId", "number");
CREATE INDEX "StockPiece_organizationId_itemId_idx" ON "StockPiece"("organizationId", "itemId");
CREATE INDEX "StockPiece_takenLineId_idx" ON "StockPiece"("takenLineId");

ALTER TABLE "StockPiece" ADD CONSTRAINT "StockPiece_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "StockPiece" ADD CONSTRAINT "StockPiece_organizationId_itemId_fkey" FOREIGN KEY ("organizationId", "itemId") REFERENCES "StockItem"("organizationId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "StockPiece" ADD CONSTRAINT "StockPiece_takenLineId_fkey" FOREIGN KEY ("takenLineId") REFERENCES "StockSlipLine"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Row-level security as every inventory table has it.
ALTER TABLE "StockPiece" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "StockPiece"
  USING (
    current_setting('app.organization_id', true) = '*'
    OR "organizationId"::text = current_setting('app.organization_id', true)
  );
