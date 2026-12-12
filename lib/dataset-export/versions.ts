// Dataset export versions (#257): load a campaign's judgments, build the v2
// files and store them as a new version. A version's bytes never change after
// it is written, so its hashes (and #258's Merkle root) stay true.
import prisma from "@/lib/prisma";
import { explorerUrl } from "@/lib/stellar/config";
import { labelerTierName } from "@/lib/gamification/tiers";
import { buildExport, EXPORT_SCHEMA, type JudgmentInput } from "./format";
import { merkleRootHex } from "./merkle";

/** Payout statuses whose tx hash the network accepted (same set as payout-settle-watch). */
export const PAID_STATUSES = ["sent", "confirmed"] as const;

/** Most judgments one version holds; matches the v1 export's limit. */
export const MAX_EXPORT_ROWS = 50_000;

export class ExportTooLargeError extends Error {
  constructor(readonly rowCount: number) {
    super(`the campaign has ${rowCount} judgments, above the ${MAX_EXPORT_ROWS} one export version holds`);
    this.name = "ExportTooLargeError";
  }
}

type Db = Pick<typeof prisma, "submission">;

/** Every non-gold judgment in the campaign from a real contributor, as export input. */
export async function loadJudgments(campaignId: string, db: Db = prisma): Promise<JudgmentInput[]> {
  const subs = await db.submission.findMany({
    where: { isGoldCheck: false, user: { isTestAccount: false }, task: { campaignId } },
    select: {
      id: true,
      taskId: true,
      choice: true,
      reason: true,
      walletAddress: true,
      userId: true,
      labelerTier: true,
      payoutStatus: true,
      payoutTxHash: true,
      createdAt: true,
      task: { select: { prompt: true, responseA: true, responseB: true, category: true, modelA: true, modelB: true } },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: MAX_EXPORT_ROWS + 1,
  });
  if (subs.length > MAX_EXPORT_ROWS) throw new ExportTooLargeError(subs.length);
  return subs.map((s) => ({
    id: s.id,
    campaignId,
    taskId: s.taskId,
    prompt: s.task.prompt,
    responseA: s.task.responseA,
    responseB: s.task.responseB,
    choice: s.choice,
    reason: s.reason,
    category: s.task.category,
    modelA: s.task.modelA,
    modelB: s.task.modelB,
    walletAddress: s.walletAddress,
    userId: s.userId,
    tier: labelerTierName(s.labelerTier),
    payoutTxHash: s.payoutTxHash && (PAID_STATUSES as readonly string[]).includes(s.payoutStatus) ? s.payoutTxHash : null,
    createdAt: s.createdAt,
  }));
}

/** A version's description, without its file bytes. */
export const exportSummarySelect = {
  id: true,
  campaignId: true,
  version: true,
  schema: true,
  rowCount: true,
  paidRowCount: true,
  jsonlSha256: true,
  csvSha256: true,
  merkleRoot: true,
  anchorContractId: true,
  anchorCampaign: true,
  anchorTxHash: true,
  anchoredAt: true,
  createdAt: true,
} as const;

/**
 * Build the campaign's export from its judgments now and store it as the next
 * version. Versions are numbered under the campaign row's lock, so two
 * concurrent requests get 1 and 2, never two 1s.
 */
export async function createExportVersion(campaignId: string, adminUserId: string | null) {
  const inputs = await loadJudgments(campaignId);
  const built = buildExport(inputs, explorerUrl());
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "campaigns" WHERE "id" = ${campaignId} FOR UPDATE`;
    const last = await tx.datasetExport.findFirst({
      where: { campaignId },
      orderBy: { version: "desc" },
      select: { version: true },
    });
    return tx.datasetExport.create({
      data: {
        campaignId,
        version: (last?.version ?? 0) + 1,
        schema: EXPORT_SCHEMA,
        rowCount: built.rows.length,
        paidRowCount: built.paidRowCount,
        jsonl: built.jsonl,
        csv: built.csv,
        jsonlSha256: built.jsonlSha256,
        csvSha256: built.csvSha256,
        merkleRoot: built.rows.length > 0 ? merkleRootHex(built.jsonl) : null,
        createdByAdminId: adminUserId,
      },
      select: exportSummarySelect,
    });
  });
}
