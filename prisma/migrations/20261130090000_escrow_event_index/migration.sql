-- #252: the campaign escrow's events from Stellar RPC, each recorded once
-- (primary key = RPC event ID), per-campaign credits, and the indexer cursor.

-- CreateTable
CREATE TABLE "escrow_events" (
    "id" TEXT NOT NULL,
    "contractId" TEXT NOT NULL,
    "ledger" INTEGER NOT NULL,
    "ledgerClosedAt" TIMESTAMP(3) NOT NULL,
    "txHash" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "campaign" TEXT NOT NULL,
    "amount" BIGINT,
    "data" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "escrow_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "escrow_campaign_credits" (
    "contractId" TEXT NOT NULL,
    "campaign" TEXT NOT NULL,
    "funder" TEXT,
    "funded" BIGINT NOT NULL DEFAULT 0,
    "queued" BIGINT NOT NULL DEFAULT 0,
    "released" BIGINT NOT NULL DEFAULT 0,
    "returned" BIGINT NOT NULL DEFAULT 0,
    "closed" BOOLEAN NOT NULL DEFAULT false,
    "events" INTEGER NOT NULL DEFAULT 0,
    "lastLedger" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "escrow_campaign_credits_pkey" PRIMARY KEY ("contractId","campaign")
);

-- CreateTable
CREATE TABLE "escrow_index_cursors" (
    "contractId" TEXT NOT NULL,
    "cursor" TEXT,
    "startLedger" INTEGER NOT NULL,
    "latestLedger" INTEGER NOT NULL DEFAULT 0,
    "lagLedgers" INTEGER NOT NULL DEFAULT 0,
    "lastRunAt" TIMESTAMP(3),
    "gapDetected" BOOLEAN NOT NULL DEFAULT false,
    "lastError" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "escrow_index_cursors_pkey" PRIMARY KEY ("contractId")
);

-- CreateIndex
CREATE INDEX "escrow_events_contractId_campaign_idx" ON "escrow_events"("contractId", "campaign");

-- CreateIndex
CREATE INDEX "escrow_events_contractId_ledger_idx" ON "escrow_events"("contractId", "ledger");
