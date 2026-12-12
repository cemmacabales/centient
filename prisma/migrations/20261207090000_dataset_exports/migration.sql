-- #257: versioned dataset exports (v2). Bytes stored as generated.
CREATE TABLE "dataset_exports" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "schema" TEXT NOT NULL,
    "rowCount" INTEGER NOT NULL,
    "paidRowCount" INTEGER NOT NULL,
    "jsonl" TEXT NOT NULL,
    "csv" TEXT NOT NULL,
    "jsonlSha256" TEXT NOT NULL,
    "csvSha256" TEXT NOT NULL,
    "createdByAdminId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "dataset_exports_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "dataset_exports_campaignId_version_key" ON "dataset_exports"("campaignId", "version");

ALTER TABLE "dataset_exports" ADD CONSTRAINT "dataset_exports_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE;
