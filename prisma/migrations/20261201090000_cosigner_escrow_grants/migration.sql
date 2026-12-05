-- #253: the policy co-signer decides escrow calls and the released-tranche
-- payout rule from partner campaigns and the task -> campaign link. Its role
-- holds no default privileges (ADR-0001), so grant exactly the columns it
-- reads. The role exists only where the co-signer is deployed; elsewhere this
-- is a no-op.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'centient_cosigner') THEN
    GRANT SELECT ("id", "campaignId") ON "tasks" TO centient_cosigner;
    GRANT SELECT ("id", "campaignId", "contractId", "partnerAccount") ON "partner_campaigns" TO centient_cosigner;
  END IF;
END
$$;
