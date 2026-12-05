import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma, truncateAll } from "@/tests/helpers/db";

const alerts = vi.hoisted(() => ({ send: vi.fn(async (_alert: unknown) => "sent") }));
vi.mock("@/lib/health-alert", () => ({ sendDedupedDiscordAlert: alerts.send }));

import { alertOnIndexerLag, anchorKey, campaignKey } from "@/lib/stellar/escrow/upkeep";

// #263: the upkeep job alerts when the indexer (#252) falls behind.

const CONTRACT = "CDR5R7WRYSOTL5SWFL66L3N5ZRKODU6K3NFRX4V4TNCXPTFDNLDNIXUU";
const rpcAt = (sequence: number) => ({ getLatestLedger: async () => ({ id: "x", sequence, protocolVersion: 23 }) as never });

beforeEach(async () => {
  await truncateAll();
  alerts.send.mockClear();
  vi.unstubAllEnvs();
});

async function cursor(coveredLedger: number) {
  await prisma.escrowIndexCursor.create({
    data: { contractId: CONTRACT, startLedger: 1, latestLedger: coveredLedger, lagLedgers: 0, lastRunAt: new Date() },
  });
}

describe("indexer-lag alert", () => {
  it("fires a PAGE when the index is more than the threshold behind RPC", async () => {
    await cursor(6_000_000);
    const health = await alertOnIndexerLag(CONTRACT, rpcAt(6_000_000 + 721));
    expect(health).toMatchObject({ status: "lagging", lagLedgers: 721, alerted: true });
    expect(alerts.send).toHaveBeenCalledTimes(1);
    expect(alerts.send.mock.calls[0][0]).toMatchObject({ key: `escrow-index-lag:${CONTRACT}`, severity: "PAGE" });
    expect(JSON.stringify(alerts.send.mock.calls[0][0])).toMatch(/721 ledgers/);
  });

  it("stays quiet within the threshold, and honours ESCROW_INDEX_MAX_LAG_LEDGERS", async () => {
    await cursor(6_000_000);
    expect(await alertOnIndexerLag(CONTRACT, rpcAt(6_000_720))).toMatchObject({ status: "ok", alerted: false });
    expect(alerts.send).not.toHaveBeenCalled();
    vi.stubEnv("ESCROW_INDEX_MAX_LAG_LEDGERS", "100");
    expect(await alertOnIndexerLag(CONTRACT, rpcAt(6_000_101))).toMatchObject({ status: "lagging", alerted: true });
  });

  it("fires when the indexer never ran, or recorded a gap", async () => {
    expect(await alertOnIndexerLag(CONTRACT, rpcAt(1))).toMatchObject({ status: "never_run", alerted: true });
    await prisma.escrowIndexCursor.create({
      data: { contractId: CONTRACT, startLedger: 1, latestLedger: 5, lagLedgers: 0, lastRunAt: new Date(), gapDetected: true, lastError: "fell out of retention" },
    });
    const gap = await alertOnIndexerLag(CONTRACT, rpcAt(6));
    expect(gap).toMatchObject({ status: "gap", alerted: true });
    expect(JSON.stringify(alerts.send.mock.calls.at(-1)?.[0])).toMatch(/fell out of retention/);
  });
});

describe("storage keys match the contract's DataKey encoding", () => {
  it("encodes Campaign(id) and Anchor(id, export) as persistent contract data", () => {
    const k = campaignKey(CONTRACT, "c1").contractData();
    expect(k.durability().name).toBe("persistent");
    expect(k.key().vec()!.map((v) => v.switch().name)).toEqual(["scvSymbol", "scvString"]);
    expect(anchorKey(CONTRACT, "c1", "e1").contractData().key().vec()!.length).toBe(3);
  });
});
