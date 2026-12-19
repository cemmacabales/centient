-- #249: approved signer sets for the signer monitor, and the append-only log of
-- every approval.
CREATE TABLE "signer_baselines" (
    "account" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "masterWeight" INTEGER NOT NULL,
    "lowThreshold" INTEGER NOT NULL,
    "medThreshold" INTEGER NOT NULL,
    "highThreshold" INTEGER NOT NULL,
    "signers" JSONB NOT NULL,
    "approvedBy" TEXT NOT NULL,
    "note" TEXT,
    "approvedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "signer_baselines_pkey" PRIMARY KEY ("account")
);

CREATE TABLE "signer_baseline_approvals" (
    "id" TEXT NOT NULL,
    "account" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "previous" JSONB,
    "next" JSONB NOT NULL,
    "approvedBy" TEXT NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "signer_baseline_approvals_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "signer_baseline_approvals_account_createdAt_idx" ON "signer_baseline_approvals"("account", "createdAt");

-- The approval log is append-only.
CREATE FUNCTION signer_baseline_approvals_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'signer_baseline_approvals is append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER signer_baseline_approvals_no_change
  BEFORE UPDATE OR DELETE ON "signer_baseline_approvals"
  FOR EACH ROW EXECUTE FUNCTION signer_baseline_approvals_append_only();
