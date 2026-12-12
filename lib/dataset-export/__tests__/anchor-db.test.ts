import { beforeEach, describe, expect, it, vi } from "vitest";
import { anchorExport, AnchorUnavailableError, type AnchorPorts } from "../anchor";
import { merkleRootHex } from "../merkle";
import { createExportVersion } from "../versions";
import { EscrowError } from "@/lib/stellar/escrow";
import type { EscrowAdminCall } from "@/lib/stellar/cosigner-escrow";
import { prisma, truncateAll } from "@/tests/helpers/db";
import { createAdminUser, createCampaign, createTask, createUser, makeWallet } from "@/tests/helpers/factories";

const ESCROW = "CDR5R7WRYSOTL5SWFL66L3N5ZRKODU6K3NFRX4V4TNCXPTFDNLDNIXUU";
const TX = "a1".repeat(32);
let n = 0;

async function campaignWithJudgments(opts: { partner?: boolean; judgments?: number } = {}) {
  const admin = await createAdminUser({ email: `anchor-${++n}@test.com` });
  const campaign = await createCampaign({ adminUserId: admin.id });
  for (let i = 0; i < (opts.judgments ?? 2); i++) {
    const wallet = makeWallet();
    const user = await createUser({ walletAddress: wallet });
    const task = await createTask({ campaignId: campaign.id, prompt: `p-${wallet}` });
    await prisma.submission.create({
      data: { walletAddress: wallet, userId: user.id, taskId: task.id, choice: "A", reason: "a reason long enough", payoutAmountUnits: 1n },
    });
  }
  const partner =
    opts.partner === false
      ? null
      : await prisma.partnerCampaign.create({
          data: {
            partnerAccount: "GPARTNER",
            contractId: ESCROW,
            name: "pilot",
            budgetUnits: 10_000_000n,
            trancheCapUnits: 10_000_000n,
            campaignId: campaign.id,
          },
        });
  return { campaign, partner };
}

function ports(over: Partial<AnchorPorts> = {}): AnchorPorts & { calls: EscrowAdminCall[] } {
  const calls: EscrowAdminCall[] = [];
  return {
    calls,
    contractId: () => ESCROW,
    submit: async (call) => {
      calls.push(call);
      return TX;
    },
    readRoot: async () => null,
    ...over,
  };
}

beforeEach(async () => {
  await truncateAll();
  await prisma.escrowEvent.deleteMany();
});

describe("anchorExport (#258)", () => {
  it("anchors the stored export's root under the partner campaign and records the tx", async () => {
    const { campaign, partner } = await campaignWithJudgments();
    const v = await createExportVersion(campaign.id, null);
    const stored = await prisma.datasetExport.findUniqueOrThrow({ where: { id: v.id } });
    expect(v.merkleRoot).toBe(merkleRootHex(stored.jsonl));

    const p = ports();
    const anchored = await anchorExport(v.id, p);
    expect(p.calls).toEqual([{ method: "anchor", campaign: partner!.id, export: v.id, root: v.merkleRoot }]);
    expect(anchored).toMatchObject({ anchorTxHash: TX, anchorCampaign: partner!.id, anchorContractId: ESCROW });
    expect(anchored.anchoredAt).toBeInstanceOf(Date);

    // Idempotent: a second call sends nothing.
    await anchorExport(v.id, p);
    expect(p.calls).toHaveLength(1);
  });

  it("recovers a lost reply from the contract and the indexed event", async () => {
    const { campaign, partner } = await campaignWithJudgments();
    const v = await createExportVersion(campaign.id, null);
    const already = new EscrowError("anchor", "AlreadyAnchored", { contractCode: 11 });
    const p = ports({
      submit: async () => {
        throw already;
      },
      readRoot: async () => v.merkleRoot,
    });
    await expect(anchorExport(v.id, p)).rejects.toMatchObject({ status: 503 });

    await prisma.escrowEvent.create({
      data: {
        id: "evt-1",
        contractId: ESCROW,
        ledger: 1,
        ledgerClosedAt: new Date(),
        txHash: "b2".repeat(32),
        kind: "anchored",
        campaign: partner!.id,
        data: { campaign: partner!.id, export: v.id, root: v.merkleRoot },
      },
    });
    expect((await anchorExport(v.id, p)).anchorTxHash).toBe("b2".repeat(32));
  });

  it("refuses when the contract holds a different root", async () => {
    const { campaign } = await campaignWithJudgments();
    const v = await createExportVersion(campaign.id, null);
    const p = ports({
      submit: async () => {
        throw new EscrowError("anchor", "AlreadyAnchored", { contractCode: 11 });
      },
      readRoot: async () => "ff".repeat(32),
    });
    await expect(anchorExport(v.id, p)).rejects.toThrow(/different root/);
  });

  it("refuses a non-partner campaign, an empty export, and another escrow", async () => {
    const plain = await campaignWithJudgments({ partner: false });
    const v1 = await createExportVersion(plain.campaign.id, null);
    await expect(anchorExport(v1.id, ports())).rejects.toThrow(/partner escrow campaign/);

    const empty = await campaignWithJudgments({ judgments: 0 });
    const v2 = await createExportVersion(empty.campaign.id, null);
    expect(v2.merkleRoot).toBeNull();
    await expect(anchorExport(v2.id, ports())).rejects.toThrow(/no rows/);

    const other = await campaignWithJudgments();
    const v3 = await createExportVersion(other.campaign.id, null);
    await expect(anchorExport(v3.id, ports({ contractId: () => "COTHER" }))).rejects.toBeInstanceOf(AnchorUnavailableError);
  });

  it("passes other escrow failures through, recording nothing", async () => {
    const { campaign } = await campaignWithJudgments();
    const v = await createExportVersion(campaign.id, null);
    const boom = vi.fn(async () => {
      throw new EscrowError("anchor", "the co-signer refused");
    });
    await expect(anchorExport(v.id, ports({ submit: boom }))).rejects.toBeInstanceOf(EscrowError);
    expect((await prisma.datasetExport.findUniqueOrThrow({ where: { id: v.id } })).anchorTxHash).toBeNull();
  });
});
