import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Contract, Keypair, nativeToScVal, type rpc, xdr } from "@stellar/stellar-sdk";
import { prisma, truncateAll } from "@/tests/helpers/db";
import { createAdminUser, createCampaign, createTask, createUser, makeWallet } from "@/tests/helpers/factories";
import { requestVerification, updatePreferences, verifyContactEmail } from "@/lib/contact-email";

vi.mock("@/lib/health-alert", () => ({ sendDedupedDiscordAlert: vi.fn(async () => "sent") }));

import { indexEscrowEvents, type EventsRpc } from "@/lib/stellar/escrow/indexer";
import { readEscrowLink, readRecordedFunder, type EscrowRecordsReader } from "@/lib/stellar/cosigner-escrow-reader";

// #253 on a real database: a released tranche credits the Centient campaign it
// funds once (a replay credits 0) and queues #260's new-work notice; and the
// co-signer's read-only role can make the released-tranche decision with the
// column grants the migration gives it, and nothing more.

const CONTRACT = "CDR5R7WRYSOTL5SWFL66L3N5ZRKODU6K3NFRX4V4TNCXPTFDNLDNIXUU";
const PARTNER = Keypair.random().publicKey();
const ESCROW_CAMPAIGN = "1f0e2d3c-4b5a-4987-8766-554433221100";
const REWARD = 1_000_000n;
const MORNING = new Date("2026-12-01T01:00:00Z");

const sym = (s: string) => xdr.ScVal.scvSymbol(s);
const i128 = (n: bigint) => nativeToScVal(n, { type: "i128" });
function map(fields: Record<string, xdr.ScVal>): xdr.ScVal {
  return xdr.ScVal.scvMap(
    Object.keys(fields)
      .sort()
      .map((k) => new xdr.ScMapEntry({ key: sym(k), val: fields[k] })),
  );
}
const toid = (ledger: number, i: number) => `${(BigInt(ledger) << 32n).toString().padStart(19, "0")}-${String(i).padStart(10, "0")}`;

function released(ledger: number, amount: bigint): rpc.Api.EventResponse {
  return {
    id: toid(ledger, 1),
    type: "contract",
    ledger,
    ledgerClosedAt: new Date(1_800_000_000_000 + ledger * 5000).toISOString(),
    transactionIndex: 1,
    operationIndex: 0,
    inSuccessfulContractCall: true,
    txHash: `${ledger}`.padStart(64, "a"),
    contractId: new Contract(CONTRACT),
    topic: [sym("released"), nativeToScVal(ESCROW_CAMPAIGN, { type: "string" })],
    value: map({ amount: i128(amount), escrowed: i128(0n), to: nativeToScVal(PARTNER, { type: "address" }) }),
  };
}

class FakeRpc implements EventsRpc {
  events: rpc.Api.EventResponse[] = [];
  async getLatestLedger() {
    return { id: "x", sequence: 7_000_000, protocolVersion: 23 } as never;
  }
  async getEvents(req: rpc.Api.GetEventsRequest): Promise<rpc.Api.GetEventsResponse> {
    const page = this.events.filter((e) => (req.cursor ? e.id > req.cursor : e.ledger >= (req.startLedger as number)));
    return { events: page, cursor: page.at(-1)?.id ?? req.cursor ?? toid(7_000_000, 0), latestLedger: 7_000_000, oldestLedger: 1 } as never;
  }
}

async function linkedCampaign() {
  const admin = await createAdminUser({ email: `a${Math.random()}@example.com` });
  const campaign = await createCampaign({ adminUserId: admin.id, rewardUnits: REWARD });
  await prisma.partnerCampaign.create({
    data: { id: ESCROW_CAMPAIGN, partnerAccount: PARTNER, contractId: CONTRACT, name: "Pilot", budgetUnits: 100_000_000n, trancheCapUnits: 50_000_000n, campaignId: campaign.id },
  });
  return campaign;
}

async function optedInContributor(n: number) {
  const user = await createUser({ walletAddress: makeWallet(n) });
  const req = await requestVerification(user.id, `c${n}@example.com`, MORNING);
  if (!req.ok) throw new Error(req.error);
  await verifyContactEmail(req.token, MORNING);
  await updatePreferences(user.id, { notifyNewWork: true, notifyReminders: false }, MORNING);
  return user;
}

beforeAll(async () => {
  // The co-signer's role, as deployed: no default privileges, then exactly
  // what the migrations grant it.
  await prisma.$executeRawUnsafe(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'centient_cosigner') THEN CREATE ROLE centient_cosigner NOLOGIN; END IF; END $$;`);
  await prisma.$executeRawUnsafe(`GRANT USAGE ON SCHEMA public TO centient_cosigner`);
  await prisma.$executeRawUnsafe(`GRANT SELECT ON submissions, payout_jobs, payout_attempts TO centient_cosigner`);
  const migration = readFileSync(path.resolve(__dirname, "../../../../prisma/migrations/20261201090000_cosigner_escrow_grants/migration.sql"), "utf8");
  await prisma.$executeRawUnsafe(migration);
});

beforeEach(async () => {
  await truncateAll();
  await prisma.partnerCampaign.deleteMany();
});

describe("a released tranche funds its Centient campaign", () => {
  it("credits the balance once, and a replay credits 0", async () => {
    const campaign = await linkedCampaign();
    await createTask({ campaignId: campaign.id, prompt: `q${Math.random()}` });
    const fake = new FakeRpc();
    fake.events = [released(6_100_000, 5_000_000n)];

    await indexEscrowEvents({ contractId: CONTRACT, rpc: fake, startLedger: 6_000_000 });
    const after = await prisma.campaignBalance.findUnique({ where: { campaignId: campaign.id } });
    expect(after?.balanceUnits).toBe(5_000_000n);
    const ledger = await prisma.balanceLedger.findMany({ where: { campaignId: campaign.id } });
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({ type: "DEPOSIT", amountUnits: 5_000_000n });
    expect(ledger[0].note).toContain(fake.events[0].txHash);

    // Replay the same range from scratch: the event is already recorded.
    await prisma.escrowIndexCursor.deleteMany();
    const replay = await indexEscrowEvents({ contractId: CONTRACT, rpc: fake, startLedger: 6_000_000 });
    expect(replay).toMatchObject({ recorded: 0, duplicates: 1 });
    expect((await prisma.campaignBalance.findUnique({ where: { campaignId: campaign.id } }))?.balanceUnits).toBe(5_000_000n);
    expect(await prisma.balanceLedger.count({ where: { campaignId: campaign.id } })).toBe(1);
  });

  it("queues funded_work_available (source tranche_release, keyed on the tx) once", async () => {
    const user = await optedInContributor(1);
    const campaign = await linkedCampaign();
    await createTask({ campaignId: campaign.id, prompt: `q${Math.random()}` });
    await createTask({ campaignId: campaign.id, prompt: `q${Math.random()}` });
    const fake = new FakeRpc();
    fake.events = [released(6_100_000, 5_000_000n)];

    await indexEscrowEvents({ contractId: CONTRACT, rpc: fake, startLedger: 6_000_000 });
    await prisma.escrowIndexCursor.deleteMany();
    await indexEscrowEvents({ contractId: CONTRACT, rpc: fake, startLedger: 6_000_000 });

    const sends = await prisma.emailSend.findMany({ where: { kind: "funded_work" } });
    expect(sends).toHaveLength(1);
    expect(sends[0]).toMatchObject({ userId: user.id, eventKey: `tranche_release:${fake.events[0].txHash}` });
    expect(sends[0].payload).toMatchObject({ campaignId: campaign.id, source: "tranche_release", taskCount: 2 });
  });

  it("credits nothing for a partner campaign not linked to a Centient campaign", async () => {
    await prisma.partnerCampaign.create({
      data: { id: ESCROW_CAMPAIGN, partnerAccount: PARTNER, contractId: CONTRACT, name: "Unlinked", budgetUnits: 1n, trancheCapUnits: 1n },
    });
    const fake = new FakeRpc();
    fake.events = [released(6_100_000, 5_000_000n)];
    const report = await indexEscrowEvents({ contractId: CONTRACT, rpc: fake, startLedger: 6_000_000 });
    expect(report.recorded).toBe(1);
    expect(await prisma.balanceLedger.count()).toBe(0);
  });
});

describe("the co-signer's read-only role decides the released-tranche rule", () => {
  /** Run the deployed reads as centient_cosigner, inside a rolled-back transaction. */
  async function asCoSigner<T>(read: (db: EscrowRecordsReader) => Promise<T>): Promise<T> {
    let out: T | undefined;
    await prisma
      .$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL ROLE centient_cosigner");
        out = await read(tx as unknown as EscrowRecordsReader);
        throw new Error("rollback");
      })
      .catch((e) => {
        if ((e as Error).message !== "rollback") throw e;
      });
    return out as T;
  }

  it("sums what the campaign paid (hash or open envelope), not this payout, not other campaigns", async () => {
    const campaign = await linkedCampaign();
    const other = await createCampaign({ rewardUnits: REWARD });
    const t1 = await createTask({ campaignId: campaign.id, prompt: `q${Math.random()}` });
    const t2 = await createTask({ campaignId: campaign.id, prompt: `q${Math.random()}` });
    const t3 = await createTask({ campaignId: campaign.id, prompt: `q${Math.random()}` });
    const t4 = await createTask({ campaignId: campaign.id, prompt: `q${Math.random()}` });
    const tOther = await createTask({ campaignId: other.id, prompt: `q${Math.random()}` });
    const sub = async (taskId: string, n: number, over: { payoutTxHash?: string; payoutStatus?: string } = {}) => {
      const u = await createUser({ walletAddress: makeWallet(100 + n) });
      return prisma.submission.create({
        data: { userId: u.id, taskId, choice: "A", reason: "r", payoutAmountUnits: REWARD, payoutStatus: over.payoutStatus ?? "pending", payoutTxHash: over.payoutTxHash ?? null, walletAddress: u.walletAddress },
      });
    };
    await sub(t1.id, 1, { payoutTxHash: "h1", payoutStatus: "paid" }); // paid
    const open = await sub(t2.id, 2); // envelope in flight
    await prisma.payoutAttempt.create({ data: { submissionId: open.id, envelopeHash: "e2", status: "open", expiresAt: new Date(Date.now() + 180_000) } });
    await sub(t3.id, 3); // not paid yet: doesn't count
    const current = await sub(t4.id, 4); // the payout being decided
    await sub(tOther.id, 5, { payoutTxHash: "h5", payoutStatus: "paid" }); // other campaign

    const link = await asCoSigner((db) => readEscrowLink(db, { kind: "submission", id: current.id }));
    expect(link).toEqual({ escrowCampaign: ESCROW_CAMPAIGN, contractId: CONTRACT, paidUnits: 2n * REWARD });
    expect(await asCoSigner((db) => readRecordedFunder(db, CONTRACT, ESCROW_CAMPAIGN))).toBe(PARTNER);
    const elsewhere = await sub(tOther.id, 6);
    expect(await asCoSigner((db) => readEscrowLink(db, { kind: "submission", id: elsewhere.id }))).toBeNull();
  });

  it("still can't read anything it wasn't granted", async () => {
    await expect(
      asCoSigner((db) => db.$queryRaw`SELECT "budgetUnits" FROM "partner_campaigns" LIMIT 1` as Promise<unknown>),
    ).rejects.toThrow(/permission denied/);
    await expect(asCoSigner((db) => db.$queryRaw`SELECT "prompt" FROM "tasks" LIMIT 1` as Promise<unknown>)).rejects.toThrow(
      /permission denied/,
    );
  });
});
