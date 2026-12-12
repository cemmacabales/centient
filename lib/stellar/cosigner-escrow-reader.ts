// The deployed co-signer's reads for escrow decisions (#253): the contract
// through Stellar RPC, and Centient's records through the co-signer's own
// read-only role. Grants for the columns below are in migrations
// 20261201090000_cosigner_escrow_grants, 20261207100000_dataset_export_anchor and docs/cosigner-deployment.md.
import { createEscrowClient, readCampaign, readEscrowConfig } from "@/lib/stellar/escrow";
import type { CoSignerEscrow, EscrowLink, OnChainCampaign } from "./cosigner-escrow";
import type { PayoutReference } from "./payout-envelope";

type Env = Readonly<Record<string, string | undefined>>;

/** The database surface these reads need, structurally typed like `LedgerReader`. */
export interface EscrowRecordsReader {
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): PromiseLike<T>;
}

function clientFor(contractId: string, env: Env) {
  return createEscrowClient({ env: { ...env, ESCROW_CONTRACT_ID: contractId } });
}

/** The submission a payout reference settles, or null for a lump-sum withdrawal. */
async function submissionFor(db: EscrowRecordsReader, reference: PayoutReference): Promise<string | null> {
  if (reference.kind === "submission") return reference.id;
  const [job] = await db.$queryRaw<{ submissionId: string | null }[]>`
    SELECT "submissionId" FROM "payout_jobs" WHERE "id" = ${reference.id}
  `;
  return job?.submissionId ?? null;
}

/**
 * The escrow-funded campaign a payout draws on and what that campaign has paid
 * besides it: payouts with a hash, or with an envelope that may still land.
 * One statement, so one snapshot.
 */
export async function readEscrowLink(db: EscrowRecordsReader, reference: PayoutReference): Promise<EscrowLink | null> {
  const submissionId = await submissionFor(db, reference);
  if (!submissionId) return null;
  const [row] = await db.$queryRaw<{ escrowCampaign: string; contractId: string; paidUnits: bigint | string }[]>`
    SELECT pc."id" AS "escrowCampaign", pc."contractId",
      COALESCE((
        SELECT SUM(s2."payoutAmountUnits")
        FROM "submissions" s2 JOIN "tasks" t2 ON t2."id" = s2."taskId"
        WHERE t2."campaignId" = pc."campaignId"
          AND s2."id" <> ${submissionId}
          AND (
            s2."payoutTxHash" IS NOT NULL
            OR EXISTS (SELECT 1 FROM "payout_attempts" a WHERE a."submissionId" = s2."id" AND a."status" = 'open')
            OR EXISTS (SELECT 1 FROM "payout_jobs" j WHERE j."submissionId" = s2."id" AND j."txHash" IS NOT NULL)
          )
      ), 0)::bigint AS "paidUnits"
    FROM "submissions" s
    JOIN "tasks" t ON t."id" = s."taskId"
    JOIN "partner_campaigns" pc ON pc."campaignId" = t."campaignId"
    WHERE s."id" = ${submissionId}
  `;
  if (!row) return null;
  return { escrowCampaign: row.escrowCampaign, contractId: row.contractId, paidUnits: BigInt(row.paidUnits) };
}

export async function readRecordedFunder(db: EscrowRecordsReader, contractId: string, campaign: string): Promise<string | null> {
  const [row] = await db.$queryRaw<{ partnerAccount: string }[]>`
    SELECT "partnerAccount" FROM "partner_campaigns" WHERE "id" = ${campaign} AND "contractId" = ${contractId}
  `;
  return row?.partnerAccount ?? null;
}

/** #258: an export's stored JSONL, only through the partner campaign's link to its Centient campaign. */
export async function readExportFile(db: EscrowRecordsReader, contractId: string, campaign: string, exportId: string): Promise<string | null> {
  const [row] = await db.$queryRaw<{ jsonl: string }[]>`
    SELECT de."jsonl"
    FROM "dataset_exports" de
    JOIN "partner_campaigns" pc ON pc."campaignId" = de."campaignId"
    WHERE de."id" = ${exportId} AND pc."id" = ${campaign} AND pc."contractId" = ${contractId}
  `;
  return row?.jsonl ?? null;
}

/** The co-signer's escrow port, as deployed. */
export function deployedCoSignerEscrow(db: EscrowRecordsReader, env: Env = process.env): CoSignerEscrow {
  return {
    contractId: env.ESCROW_CONTRACT_ID?.trim() || null,
    async readAdmin(contractId) {
      return (await readEscrowConfig(clientFor(contractId, env))).admin;
    },
    async readCampaign(contractId, campaign): Promise<OnChainCampaign | null> {
      const c = await readCampaign(campaign, clientFor(contractId, env));
      if (!c) return null;
      return {
        funder: c.funder,
        tranche_cap: BigInt(c.tranche_cap),
        funded: BigInt(c.funded),
        released: BigInt(c.released),
        returned: BigInt(c.returned),
        queued: BigInt(c.queued),
        closed: c.closed,
      };
    },
    recordedFunder: (contractId, campaign) => readRecordedFunder(db, contractId, campaign),
    linkForPayout: (reference) => readEscrowLink(db, reference),
    exportFile: (contractId, campaign, exportId) => readExportFile(db, contractId, campaign, exportId),
  };
}
