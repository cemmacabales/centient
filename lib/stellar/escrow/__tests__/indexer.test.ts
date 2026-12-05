import { beforeEach, describe, expect, it, vi } from "vitest";
import { Contract, Keypair, nativeToScVal, type rpc, xdr } from "@stellar/stellar-sdk";
import { prisma, truncateAll } from "@/tests/helpers/db";

const alerts = vi.hoisted(() => ({ send: vi.fn(async () => "sent") }));
vi.mock("@/lib/health-alert", () => ({ sendDedupedDiscordAlert: alerts.send }));

import { cursorLedger, decodeEscrowEvent, indexEscrowEvents, indexerHealth, type EventsRpc } from "@/lib/stellar/escrow/indexer";

// Real database: "one row per event ID" and "a replay credits 0" are
// properties the database decides. RPC is a fake that pages like the real one.

const CONTRACT = "CDR5R7WRYSOTL5SWFL66L3N5ZRKODU6K3NFRX4V4TNCXPTFDNLDNIXUU";
const OTHER = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
const FUNDER = Keypair.random().publicKey();
const CAMPAIGN = "fafb1c1d-2c75-47e1-bf20-c765da5990b9";

function toid(ledger: number, index: number): string {
  return `${(BigInt(ledger) << 32n).toString().padStart(19, "0")}-${String(index).padStart(10, "0")}`;
}

const sym = (s: string) => xdr.ScVal.scvSymbol(s);
const i128 = (n: bigint) => nativeToScVal(n, { type: "i128" });
function map(fields: Record<string, xdr.ScVal>): xdr.ScVal {
  return xdr.ScVal.scvMap(
    Object.keys(fields)
      .sort()
      .map((k) => new xdr.ScMapEntry({ key: sym(k), val: fields[k] })),
  );
}

function event(
  ledger: number,
  index: number,
  kind: string,
  data: Record<string, xdr.ScVal>,
  options: { contract?: string; campaign?: string } = {},
): rpc.Api.EventResponse {
  return {
    id: toid(ledger, index),
    type: "contract",
    ledger,
    ledgerClosedAt: new Date(1_800_000_000_000 + ledger * 5000).toISOString(),
    transactionIndex: 1,
    operationIndex: 0,
    inSuccessfulContractCall: true,
    txHash: `${ledger}`.padStart(64, "0"),
    contractId: new Contract(options.contract ?? CONTRACT),
    topic: [sym(kind), nativeToScVal(options.campaign ?? CAMPAIGN, { type: "string" })],
    value: map(data),
  };
}

const funded = (ledger: number, index: number, amount: bigint, campaign = CAMPAIGN) =>
  event(
    ledger,
    index,
    "funded",
    {
      amount: i128(amount),
      escrowed: i128(amount),
      funder: nativeToScVal(FUNDER, { type: "address" }),
      tranche_cap: i128(5_000_000n),
    },
    { campaign },
  );

/** Pages like RPC: by start ledger or cursor, `limit` at a time, ending with a cursor. */
class FakeRpc implements EventsRpc {
  events: rpc.Api.EventResponse[] = [];
  latest = 6_000_000;
  oldest = 1;
  calls = 0;
  failNextWith: string | null = null;

  async getLatestLedger() {
    return { id: "x", sequence: this.latest, protocolVersion: 23 } as unknown as Awaited<ReturnType<rpc.Server["getLatestLedger"]>>;
  }

  async getEvents(req: rpc.Api.GetEventsRequest): Promise<rpc.Api.GetEventsResponse> {
    this.calls += 1;
    if (this.failNextWith) {
      const message = this.failNextWith;
      this.failNextWith = null;
      throw new Error(message);
    }
    const limit = req.limit ?? 100;
    const after = (e: rpc.Api.EventResponse) =>
      req.cursor ? e.id > req.cursor : e.ledger >= (req.startLedger as number);
    const page = this.events.filter(after).slice(0, limit);
    return {
      events: page,
      cursor: page.length === limit ? page[page.length - 1].id : toid(this.latest, 0x7fffffff),
      latestLedger: this.latest,
      oldestLedger: this.oldest,
      latestLedgerCloseTime: "",
      oldestLedgerCloseTime: "",
    };
  }
}

const credit = () =>
  prisma.escrowCampaignCredit.findUnique({ where: { contractId_campaign: { contractId: CONTRACT, campaign: CAMPAIGN } } });

let fake: FakeRpc;
beforeEach(async () => {
  await truncateAll();
  alerts.send.mockClear();
  fake = new FakeRpc();
});

describe("decodeEscrowEvent", () => {
  it("decodes the escrow's events and ignores everything else", () => {
    const e = decodeEscrowEvent(funded(5_998_940, 1, 10_000_000n), CONTRACT)!;
    expect(e).toMatchObject({ kind: "funded", campaign: CAMPAIGN, amount: 10_000_000n, ledger: 5_998_940 });
    expect(e.data).toMatchObject({ funder: FUNDER, amount: "10000000", tranche_cap: "5000000" });

    expect(decodeEscrowEvent(event(1, 1, "funded", { amount: i128(1n) }, { contract: OTHER }), CONTRACT)).toBeNull();
    expect(decodeEscrowEvent(event(1, 1, "transfer", { amount: i128(1n) }), CONTRACT)).toBeNull();
    expect(decodeEscrowEvent({ ...funded(1, 1, 1n), type: "system" }, CONTRACT)).toBeNull();
  });

  it("reads the ledger out of a cursor", () => {
    expect(cursorLedger("0025765251110735872-0000000001")).toBe(5_998_940);
  });
});

describe("exactly-once crediting", () => {
  it("credits a fund event once, and a replay of the same range credits 0", async () => {
    fake.events = [funded(5_998_940, 1, 10_000_000n)];
    const first = await indexEscrowEvents({ contractId: CONTRACT, rpc: fake, startLedger: 5_990_000 });
    expect(first).toMatchObject({ status: "ok", read: 1, recorded: 1, duplicates: 0 });
    expect((await credit())?.funded).toBe(10_000_000n);

    // Replay: forget the cursor and read the same range again.
    await prisma.escrowIndexCursor.update({ where: { contractId: CONTRACT }, data: { cursor: null } });
    const replay = await indexEscrowEvents({ contractId: CONTRACT, rpc: fake });
    expect(replay).toMatchObject({ status: "ok", read: 1, recorded: 0, duplicates: 1 });
    expect((await credit())?.funded).toBe(10_000_000n);
    expect(await prisma.escrowEvent.count()).toBe(1);
  });

  it("lets the database hold one row per event ID", async () => {
    const row = {
      id: toid(1, 1),
      contractId: CONTRACT,
      ledger: 1,
      ledgerClosedAt: new Date(),
      txHash: "a",
      kind: "funded",
      campaign: CAMPAIGN,
      amount: 1n,
      data: {},
    };
    await prisma.escrowEvent.create({ data: row });
    await expect(prisma.escrowEvent.create({ data: row })).rejects.toMatchObject({ code: "P2002" });
  });

  it("two runs at once still credit each event once", async () => {
    fake.events = [funded(5_998_940, 1, 10_000_000n), funded(5_998_941, 1, 5_000_000n)];
    await prisma.escrowIndexCursor.create({ data: { contractId: CONTRACT, startLedger: 5_990_000 } });
    await Promise.allSettled([
      indexEscrowEvents({ contractId: CONTRACT, rpc: fake }),
      indexEscrowEvents({ contractId: CONTRACT, rpc: fake }),
    ]);
    expect((await credit())?.funded).toBe(15_000_000n);
    expect(await prisma.escrowEvent.count()).toBe(2);
  });

  it("keeps per-campaign totals for every kind of event", async () => {
    fake.events = [
      funded(100, 1, 30_000_000n),
      event(101, 1, "release_queued", { amount: i128(10_000_000n), executable_at: nativeToScVal(1n, { type: "u64" }) }),
      event(120, 1, "released", {
        amount: i128(10_000_000n),
        escrowed: i128(20_000_000n),
        to: nativeToScVal(FUNDER, { type: "address" }),
      }),
      event(121, 1, "release_queued", { amount: i128(5_000_000n), executable_at: nativeToScVal(1n, { type: "u64" }) }),
      event(122, 1, "anchored", { export: nativeToScVal("e1", { type: "string" }), root: xdr.ScVal.scvBytes(Buffer.alloc(32, 7)) }),
      event(130, 1, "reclaimed", {
        amount: i128(20_000_000n),
        cancelled: i128(5_000_000n),
        to: nativeToScVal(FUNDER, { type: "address" }),
      }),
    ];
    await indexEscrowEvents({ contractId: CONTRACT, rpc: fake, startLedger: 1 });
    expect(await credit()).toMatchObject({
      funder: FUNDER,
      funded: 30_000_000n,
      released: 10_000_000n,
      returned: 20_000_000n,
      queued: 0n,
      closed: true,
      events: 6,
      lastLedger: 130,
    });
  });
});

describe("the cursor", () => {
  it("resumes after a restart with no gap and no duplicate", async () => {
    fake.events = [1, 2, 3, 4, 5].map((n) => funded(1000 + n, 1, BigInt(n) * 1_000_000n));
    const a = await indexEscrowEvents({ contractId: CONTRACT, rpc: fake, startLedger: 1000, pageLimit: 2, maxPages: 1 });
    expect(a).toMatchObject({ recorded: 2, lagLedgers: fake.latest - 1002 });
    // "Restart": a new run picks up the persisted cursor.
    const b = await indexEscrowEvents({ contractId: CONTRACT, rpc: fake, pageLimit: 2 });
    expect(b).toMatchObject({ recorded: 3, duplicates: 0, lagLedgers: 0 });
    expect((await credit())?.funded).toBe(15_000_000n);
    expect(await prisma.escrowEvent.count()).toBe(5);
  });

  it("a page that fails leaves the cursor where the last good page ended", async () => {
    fake.events = [1, 2, 3, 4].map((n) => funded(1000 + n, 1, 1_000_000n));
    await indexEscrowEvents({ contractId: CONTRACT, rpc: fake, startLedger: 1000, pageLimit: 2, maxPages: 1 });
    fake.failNextWith = "socket hang up";
    const failed = await indexEscrowEvents({ contractId: CONTRACT, rpc: fake, pageLimit: 2 });
    expect(failed).toMatchObject({ status: "error", recorded: 0 });
    const resumed = await indexEscrowEvents({ contractId: CONTRACT, rpc: fake, pageLimit: 2 });
    expect(resumed).toMatchObject({ status: "ok", recorded: 2, duplicates: 0 });
    expect(await prisma.escrowEvent.count()).toBe(4);
  });

  it("starts at RPC's latest ledger when no start is configured", async () => {
    fake.events = [funded(fake.latest - 10, 1, 1n), funded(fake.latest, 1, 2n)];
    const r = await indexEscrowEvents({ contractId: CONTRACT, rpc: fake });
    expect(r.recorded).toBe(1);
  });
});

describe("RPC's retention window", () => {
  it("alerts and stops, instead of skipping, when the cursor falls out of the window", async () => {
    fake.events = [funded(5_900_000, 1, 1n)];
    await indexEscrowEvents({ contractId: CONTRACT, rpc: fake, startLedger: 5_890_000 });
    // A week passes with the indexer down: RPC's oldest ledger moves past our cursor.
    fake.oldest = fake.latest + 10;
    fake.latest += 200_000;
    fake.events.push(funded(fake.latest - 5, 1, 2n));

    const r = await indexEscrowEvents({ contractId: CONTRACT, rpc: fake });
    expect(r.status).toBe("gap");
    expect(alerts.send).toHaveBeenCalledWith(expect.objectContaining({ severity: "PAGE", key: `escrow-index-gap:${CONTRACT}` }));
    expect((await prisma.escrowIndexCursor.findUnique({ where: { contractId: CONTRACT } }))?.gapDetected).toBe(true);

    // It stays stopped, and nothing past the gap was credited.
    const calls = fake.calls;
    expect((await indexEscrowEvents({ contractId: CONTRACT, rpc: fake })).status).toBe("gap");
    expect(fake.calls).toBe(calls);
    expect((await credit())?.funded).toBe(1n);
  });

  it("treats RPC refusing an out-of-range start as a gap", async () => {
    fake.failNextWith = "startLedger must be between the oldest ledger: 5880000 and the latest ledger: 6000000";
    const r = await indexEscrowEvents({ contractId: CONTRACT, rpc: fake, startLedger: 100 });
    expect(r.status).toBe("gap");
    expect(alerts.send).toHaveBeenCalled();
  });
});

describe("indexerHealth", () => {
  it("reports live lag, so a stopped worker shows as growing lag", async () => {
    expect((await indexerHealth(CONTRACT, fake)).status).toBe("never_run");
    fake.events = [funded(fake.latest - 3, 1, 1n)];
    await indexEscrowEvents({ contractId: CONTRACT, rpc: fake, startLedger: fake.latest - 100 });
    expect(await indexerHealth(CONTRACT, fake)).toMatchObject({ status: "ok", lagLedgers: 0 });

    fake.latest += 1000; // ~83 min with no run
    expect(await indexerHealth(CONTRACT, fake)).toMatchObject({ status: "lagging", lagLedgers: 1000, lagSeconds: 5000 });
  });
});
