import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { Keypair } from "@stellar/stellar-sdk";
import { prisma, truncateAll } from "@/tests/helpers/db";
import { createAdminUser, createCampaign, createTask, createUser, makeWallet } from "@/tests/helpers/factories";
import type { ChainReader } from "@/lib/partner/campaigns";
import { partnerResults } from "@/lib/partner/results";
import { createExportVersion } from "@/lib/dataset-export/versions";
import { signPartnerToken } from "@/lib/partner/session";
import { GET as RESULTS } from "@/app/api/partner/campaigns/[id]/results/route";
import { GET as DOWNLOAD } from "@/app/api/partner/campaigns/[id]/exports/[exportId]/route";

const ESCROW = "CDR5R7WRYSOTL5SWFL66L3N5ZRKODU6K3NFRX4V4TNCXPTFDNLDNIXUU";
const EXPLORER = "https://stellar.expert/explorer/testnet";
const ANCHOR_TX = "58".repeat(32);
const partner = Keypair.random().publicKey();
const saved = { ...process.env };
let n = 0;

beforeEach(async () => {
  process.env.STELLAR_NETWORK = "testnet";
  process.env.ESCROW_CONTRACT_ID = ESCROW;
  await truncateAll();
  await prisma.partnerCampaign.deleteMany();
});
afterEach(() => {
  process.env = { ...saved };
});

/** The escrow says 1.0 USDC was released, 4.0 is still escrowed. */
const reader: ChainReader = {
  campaign: async () => ({
    funder: partner,
    tranche_cap: 10_000_000n,
    funded: 50_000_000n,
    released: 10_000_000n,
    returned: 0n,
    queued: 0n,
    queued_at: 0n,
    closed: false,
  }),
  balance: async () => ({ escrowed: 40_000_000n, released: 10_000_000n }),
};

async function judgment(taskId: string, payout: { status: string; hash?: string | null; units?: bigint; gold?: boolean }) {
  const wallet = makeWallet();
  const user = await createUser({ walletAddress: wallet });
  return prisma.submission.create({
    data: {
      walletAddress: wallet,
      userId: user.id,
      taskId,
      choice: "A",
      reason: "a reason long enough",
      payoutAmountUnits: payout.units ?? 1_000_000n,
      payoutStatus: payout.status,
      payoutTxHash: payout.hash ?? null,
      isGoldCheck: payout.gold ?? false,
    },
  });
}

/**
 * A pilot-like campaign: 3 live tasks (targets 3 + 3 + 2 = 8, one settled),
 * a gold task and a disabled task that don't count; 3 judgments paid
 * on-chain, 1 accepted on-chain but held for reconciliation, 1 pending,
 * 1 failed with a stale hash, and 1 gold check.
 */
async function pilot(account = partner) {
  const admin = await createAdminUser({ email: `results-${++n}@test.com` });
  const campaign = await createCampaign({ adminUserId: admin.id, defaultResponseTarget: 3 });
  const t1 = await createTask({ campaignId: campaign.id, prompt: `t1-${n}` });
  const t2 = await createTask({ campaignId: campaign.id, prompt: `t2-${n}` });
  const t3 = await createTask({ campaignId: campaign.id, prompt: `t3-${n}`, responseTarget: 2 });
  await prisma.task.update({ where: { id: t1.id }, data: { resolvedAt: new Date() } });
  const gold = await createTask({ campaignId: campaign.id, prompt: `gold-${n}`, isGold: true, goldAnswer: "A" });
  const off = await createTask({ campaignId: campaign.id, prompt: `off-${n}` });
  await prisma.task.update({ where: { id: off.id }, data: { disabled: true } });

  await judgment(t1.id, { status: "confirmed", hash: "a1".repeat(32) });
  await judgment(t1.id, { status: "confirmed", hash: "a2".repeat(32) });
  await judgment(t2.id, { status: "sent", hash: "a3".repeat(32) });
  await judgment(t2.id, { status: "pending" });
  await judgment(t3.id, { status: "needs_reconciliation", hash: "a6".repeat(32) });
  await judgment(t3.id, { status: "failed", hash: "a4".repeat(32) });
  await judgment(gold.id, { status: "confirmed", hash: "a5".repeat(32), gold: true });

  // The release the indexer credited, plus ledger rows that aren't escrow releases.
  await prisma.balanceLedger.createMany({
    data: [
      { campaignId: campaign.id, type: "DEPOSIT", amountUnits: 10_000_000n, note: `escrow tranche released ${"b1".repeat(32)}` },
      { campaignId: campaign.id, type: "DEPOSIT", amountUnits: 99_000_000n, note: "admin top-up" },
      { campaignId: campaign.id, type: "DEBIT_REWARD", amountUnits: 1_000_000n },
    ],
  });

  const row = await prisma.partnerCampaign.create({
    data: { partnerAccount: account, contractId: ESCROW, name: "Pilot", budgetUnits: 50_000_000n, trancheCapUnits: 10_000_000n, campaignId: campaign.id },
  });
  return { campaign, row };
}

describe("partnerResults (#256)", () => {
  it("matches the ledger for the test campaign", async () => {
    const { row } = await pilot();
    const r = await partnerResults(row, { reader, explorer: EXPLORER });

    expect(r.linked).toBe(true);
    expect(r.progress).toEqual({ tasks: 3, resolvedTasks: 1, targetJudgments: 8 });
    // Gold checks out; paid = a payout tx hash with status sent or confirmed.
    expect(r.judgments).toEqual({ total: 6, paid: 4 });
    expect(r.spend).toEqual({ paidUnits: "4000000", releasedUnits: "10000000", creditedUnits: "10000000" });
    expect(r.campaign.escrowed).toBe("40000000");

    // Reconcile against the raw ledger, the way the issue's evidence will.
    const paid = await prisma.submission.aggregate({
      where: { task: { campaignId: row.campaignId! }, isGoldCheck: false, payoutTxHash: { not: null }, payoutStatus: { in: ["sent", "confirmed", "needs_reconciliation"] } },
      _sum: { payoutAmountUnits: true },
      _count: true,
    });
    expect(r.spend.paidUnits).toBe(String(paid._sum.payoutAmountUnits));
    expect(r.judgments.paid).toBe(paid._count);
  });

  it("lists each export's version, row count and anchor tx link, newest first", async () => {
    const { campaign, row } = await pilot();
    const v1 = await createExportVersion(campaign.id, null);
    const v2 = await createExportVersion(campaign.id, null);
    await prisma.datasetExport.update({
      where: { id: v1.id },
      data: { anchorTxHash: ANCHOR_TX, anchorContractId: ESCROW, anchorCampaign: row.id, anchoredAt: new Date("2026-12-07T04:00:00Z") },
    });

    const { exports } = await partnerResults(row, { reader, explorer: EXPLORER });
    expect(exports.map((e) => e.version)).toEqual([2, 1]);
    expect(exports[1]).toMatchObject({
      id: v1.id,
      rowCount: 6,
      paidRowCount: 3,
      anchor: { txHash: ANCHOR_TX, url: `${EXPLORER}/tx/${ANCHOR_TX}`, anchoredAt: "2026-12-07T04:00:00.000Z" },
    });
    expect(exports[0]).toMatchObject({ id: v2.id, anchor: null });
    expect(exports[0]).not.toHaveProperty("jsonl");
  });

  it("shows zeros and no exports before the partner campaign is linked", async () => {
    const row = await prisma.partnerCampaign.create({
      data: { partnerAccount: partner, contractId: ESCROW, name: "New", budgetUnits: 1n, trancheCapUnits: 1n },
    });
    const r = await partnerResults(row, { reader, explorer: EXPLORER });
    expect(r).toMatchObject({ linked: false, judgments: { total: 0, paid: 0 }, exports: [] });
    expect(r.spend.releasedUnits).toBe("10000000");
  });
});

describe("partner results routes (#256)", () => {
  const bearer = async (account: string) => ({ authorization: `Bearer ${await signPartnerToken({ account, nonce: "n", issuer: "x" })}` });

  it("downloads an export version byte for byte, with its hash", async () => {
    const { campaign, row } = await pilot();
    const v = await createExportVersion(campaign.id, null);
    const stored = await prisma.datasetExport.findUniqueOrThrow({ where: { id: v.id } });

    for (const format of ["jsonl", "csv"] as const) {
      const res = await DOWNLOAD(
        new NextRequest(`http://localhost/api/partner/campaigns/${row.id}/exports/${v.id}?format=${format}`, { headers: await bearer(partner) }),
        { params: Promise.resolve({ id: row.id, exportId: v.id }) },
      );
      expect(res.status).toBe(200);
      const body = await res.text();
      expect(body).toBe(stored[format]);
      expect(res.headers.get("X-Export-Sha256")).toBe(createHash("sha256").update(body).digest("hex"));
      expect(res.headers.get("X-Export-Version")).toBe("1");
      expect(res.headers.get("Content-Disposition")).toBe(`attachment; filename="Pilot_v1.${format}"`);
    }
  });

  it("never serves another partner's campaign or another campaign's export", async () => {
    const mine = await pilot();
    const theirs = await pilot(Keypair.random().publicKey());
    const myExport = await createExportVersion(mine.campaign.id, null);
    const theirExport = await createExportVersion(theirs.campaign.id, null);
    const headers = await bearer(partner);

    const get = (id: string, exportId: string) =>
      DOWNLOAD(new NextRequest(`http://localhost/api/partner/campaigns/${id}/exports/${exportId}`, { headers }), {
        params: Promise.resolve({ id, exportId }),
      });
    expect((await get(theirs.row.id, theirExport.id)).status).toBe(404);
    expect((await get(mine.row.id, theirExport.id)).status).toBe(404);
    expect((await get(mine.row.id, "not-a-uuid")).status).toBe(404);
    expect((await get(mine.row.id, myExport.id)).status).toBe(200);

    const results = await RESULTS(new NextRequest(`http://localhost/api/partner/campaigns/${theirs.row.id}/results`, { headers }), {
      params: Promise.resolve({ id: theirs.row.id }),
    });
    expect(results.status).toBe(404);
  });

  it("refuses an unknown format", async () => {
    const { campaign, row } = await pilot();
    const v = await createExportVersion(campaign.id, null);
    const res = await DOWNLOAD(
      new NextRequest(`http://localhost/api/partner/campaigns/${row.id}/exports/${v.id}?format=xlsx`, { headers: await bearer(partner) }),
      { params: Promise.resolve({ id: row.id, exportId: v.id }) },
    );
    expect(res.status).toBe(400);
  });
});
