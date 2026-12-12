-- #258: an export's Merkle root and where it was anchored on-chain.
ALTER TABLE "dataset_exports"
  ADD COLUMN "merkleRoot" TEXT,
  ADD COLUMN "anchorContractId" TEXT,
  ADD COLUMN "anchorCampaign" TEXT,
  ADD COLUMN "anchorTxHash" TEXT,
  ADD COLUMN "anchoredAt" TIMESTAMP(3);

-- The policy co-signer recomputes the root itself from the stored JSONL
-- before it signs an anchor, so it reads exactly these columns (ADR-0001:
-- the role holds nothing by default). No-op where the role doesn't exist.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'centient_cosigner') THEN
    GRANT SELECT ("id", "campaignId", "jsonl") ON "dataset_exports" TO centient_cosigner;
  END IF;
END
$$;
