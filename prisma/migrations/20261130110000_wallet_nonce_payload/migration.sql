-- #245: keep the SEP-10 challenge itself, so a live one is handed out again
-- rather than replaced by a public request.
ALTER TABLE "wallet_nonces" ADD COLUMN "payload" TEXT;
