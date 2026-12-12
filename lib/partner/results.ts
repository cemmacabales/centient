// Partner results (#256): what a partner's money bought. Progress, judgments
// and spend come from Centient's ledger for the Centient campaign the partner
// campaign funds (#253's link); released comes from the escrow contract
// (#251's `viewCampaign`), so "paid against released" compares the two sides
// the co-signer's `above_released_tranches` rule compares.
import prisma from "@/lib/prisma";
import { explorerUrl } from "@/lib/stellar/config";
import { PAID_STATUSES } from "@/lib/dataset-export/versions";
import { viewCampaign, type ChainReader, type PartnerCampaignView } from "./campaigns";

export interface PartnerExportView {
  id: string;
  version: number;
  schema: string;
  rowCount: number;
  paidRowCount: number;
  jsonlSha256: string;
  csvSha256: string;
  merkleRoot: string | null;
  createdAt: string;
  /** Set once the export's Merkle root is anchored in the escrow (#258). */
  anchor: { txHash: string; url: string; anchoredAt: string | null } | null;
}

export interface PartnerResults {
  campaign: PartnerCampaignView;
  /** False until an admin links this partner campaign to a Centient campaign; the figures below are then zero. */
  linked: boolean;
  progress: {
    /** Tasks in the campaign, gold checks and disabled tasks left out. */
    tasks: number;
    /** Tasks whose majority is settled (`resolvedAt` set). */
    resolvedTasks: number;
    /** Judgments the tasks ask for: each task's target, or the campaign default. */
    targetJudgments: number;
  };
  judgments: {
    /**
     * Non-gold judgments in the campaign. Test accounts count here, since the
     * partner's money paid them, but exports leave them out (docs/dataset-export.md).
     */
    total: number;
    /**
     * Judgments paid on-chain: a payout tx hash with status sent, confirmed or
     * needs_reconciliation. A held payout's hash means Horizon accepted it, so
     * the money left the wallet (the daily cap counts it too, lib/payout-cap.ts).
     */
    paid: number;
  };
  spend: {
    /** USDC units paid to contributors on-chain (the `paid` judgments' payouts). */
    paidUnits: string;
    /** USDC units the escrow has released (from the contract). */
    releasedUnits: string;
    /** USDC units Centient credited the campaign from released tranches (the ledger's escrow deposits). */
    creditedUnits: string;
  };
  exports: PartnerExportView[];
}

type Db = Pick<typeof prisma, "$queryRaw" | "datasetExport">;

/** Payouts whose money left the payout wallet: settled, or accepted on-chain and held for a human. */
const PAID = [...PAID_STATUSES, "needs_reconciliation"] as string[];

/** Ledger figures for one Centient campaign. Each is one query, so it reconciles by running the same SQL. */
async function ledgerFigures(campaignId: string, db: Db) {
  const [progress] = await db.$queryRaw<{ tasks: bigint; resolved: bigint; target: bigint | null }[]>`
    SELECT COUNT(*) AS tasks,
           COUNT(*) FILTER (WHERE t."resolvedAt" IS NOT NULL) AS resolved,
           SUM(COALESCE(t."responseTarget", c."defaultResponseTarget"))::bigint AS target
    FROM "tasks" t JOIN "campaigns" c ON c."id" = t."campaignId"
    WHERE t."campaignId" = ${campaignId} AND t."isGold" = false AND t."disabled" = false
  `;
  const [judgments] = await db.$queryRaw<{ total: bigint; paid: bigint; paid_units: bigint | null }[]>`
    SELECT COUNT(*) AS total,
           COUNT(*) FILTER (WHERE s."payoutTxHash" IS NOT NULL AND s."payoutStatus" = ANY(${PAID})) AS paid,
           SUM(s."payoutAmountUnits") FILTER (WHERE s."payoutTxHash" IS NOT NULL AND s."payoutStatus" = ANY(${PAID}))::bigint AS paid_units
    FROM "submissions" s JOIN "tasks" t ON t."id" = s."taskId"
    WHERE t."campaignId" = ${campaignId} AND s."isGoldCheck" = false
  `;
  const [credited] = await db.$queryRaw<{ units: bigint | null }[]>`
    SELECT SUM("amountUnits")::bigint AS units
    FROM "balance_ledger"
    WHERE "campaignId" = ${campaignId} AND "type" = 'DEPOSIT' AND "note" LIKE 'escrow tranche released %'
  `;
  return {
    progress: {
      tasks: Number(progress?.tasks ?? 0),
      resolvedTasks: Number(progress?.resolved ?? 0),
      targetJudgments: Number(progress?.target ?? 0),
    },
    judgments: { total: Number(judgments?.total ?? 0), paid: Number(judgments?.paid ?? 0) },
    paidUnits: (judgments?.paid_units ?? 0n).toString(),
    creditedUnits: (credited?.units ?? 0n).toString(),
  };
}

/** The campaign's export versions, newest first, without their file bytes. */
export async function listPartnerExports(campaignId: string, db: Db = prisma, explorer = explorerUrl()): Promise<PartnerExportView[]> {
  const rows = await db.datasetExport.findMany({
    where: { campaignId },
    orderBy: { version: "desc" },
    select: {
      id: true,
      version: true,
      schema: true,
      rowCount: true,
      paidRowCount: true,
      jsonlSha256: true,
      csvSha256: true,
      merkleRoot: true,
      anchorTxHash: true,
      anchoredAt: true,
      createdAt: true,
    },
  });
  return rows.map((r) => ({
    id: r.id,
    version: r.version,
    schema: r.schema,
    rowCount: r.rowCount,
    paidRowCount: r.paidRowCount,
    jsonlSha256: r.jsonlSha256,
    csvSha256: r.csvSha256,
    merkleRoot: r.merkleRoot,
    createdAt: r.createdAt.toISOString(),
    anchor: r.anchorTxHash
      ? { txHash: r.anchorTxHash, url: `${explorer}/tx/${r.anchorTxHash}`, anchoredAt: r.anchoredAt?.toISOString() ?? null }
      : null,
  }));
}

type Row = Parameters<typeof viewCampaign>[0] & { campaignId: string | null };

/** Results for one of the partner's own campaigns (the caller checks ownership with `findOwnCampaign`). */
export async function partnerResults(row: Row, opts: { reader?: ChainReader; db?: Db; explorer?: string } = {}): Promise<PartnerResults> {
  const db = opts.db ?? prisma;
  const campaign = await viewCampaign(row, opts.reader);
  if (!row.campaignId) {
    return {
      campaign,
      linked: false,
      progress: { tasks: 0, resolvedTasks: 0, targetJudgments: 0 },
      judgments: { total: 0, paid: 0 },
      spend: { paidUnits: "0", releasedUnits: campaign.released, creditedUnits: "0" },
      exports: [],
    };
  }
  const [figures, exports] = await Promise.all([
    ledgerFigures(row.campaignId, db),
    listPartnerExports(row.campaignId, db, opts.explorer),
  ]);
  return {
    campaign,
    linked: true,
    progress: figures.progress,
    judgments: figures.judgments,
    spend: { paidUnits: figures.paidUnits, releasedUnits: campaign.released, creditedUnits: figures.creditedUnits },
    exports,
  };
}

/** One export of one of the partner's own campaigns, with its bytes, or null. */
export function findPartnerExport(campaignId: string | null, exportId: string) {
  if (!campaignId || !/^[0-9a-f-]{36}$/i.test(exportId)) return Promise.resolve(null);
  return prisma.datasetExport.findFirst({ where: { id: exportId, campaignId } });
}
