-- #251: campaigns partners create behind SEP-10. The id is the escrow campaign
-- key; amounts live on-chain. campaignId links a task campaign (#253).

-- CreateTable
CREATE TABLE "partner_campaigns" (
    "id" TEXT NOT NULL,
    "partnerAccount" TEXT NOT NULL,
    "contractId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "budgetUnits" BIGINT NOT NULL,
    "trancheCapUnits" BIGINT NOT NULL,
    "campaignId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "partner_campaigns_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "partner_campaigns_campaignId_key" ON "partner_campaigns"("campaignId");

-- CreateIndex
CREATE INDEX "partner_campaigns_partnerAccount_createdAt_idx" ON "partner_campaigns"("partnerAccount", "createdAt");

-- AddForeignKey
ALTER TABLE "partner_campaigns" ADD CONSTRAINT "partner_campaigns_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "campaigns"("id") ON DELETE SET NULL ON UPDATE CASCADE;
