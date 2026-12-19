import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ default: {} }));
vi.mock("@/lib/partner/campaigns", () => ({ rpcChainReader: vi.fn() }));

import { readEscrowBalances } from "../escrow";

const chain = (over: Record<string, unknown> = {}) => ({
  closed: false,
  funded: 20_000_000n,
  returned: 0n,
  queued: 0n,
  queued_at: 0n,
  tranche_cap: 10_000_000n,
  ...over,
});

describe("readEscrowBalances", () => {
  it("reports each funded campaign's balance() and totals, skipping never-funded ones", async () => {
    const reader = {
      campaign: vi.fn(async (id: string) => (id === "unfunded" ? null : chain({ closed: id === "b" }))),
      balance: vi.fn(async (id: string) =>
        id === "a" ? { escrowed: 15_000_000n, released: 5_000_000n } : { escrowed: 0n, released: 10_000_000n },
      ),
    };
    const view = await readEscrowBalances(
      [
        { id: "a", name: "Pilot A", contractId: "C1" },
        { id: "b", name: "Pilot B", contractId: "C1" },
        { id: "unfunded", name: "Draft", contractId: "C1" },
      ],
      () => reader as never,
    );
    expect(view.campaigns.map((c) => [c.name, c.status, c.escrowed, c.released])).toEqual([
      ["Pilot A", "funded", "15000000", "5000000"],
      ["Pilot B", "closed", "0", "10000000"],
    ]);
    expect(view.totalEscrowed).toBe("15000000");
    expect(view.totalReleased).toBe("15000000");
  });

  it("shows a campaign it can't read as unknown, never zero, and withholds the total", async () => {
    const reader = {
      campaign: vi.fn(async () => chain()),
      balance: vi.fn(async () => {
        throw new Error("rpc down");
      }),
    };
    const view = await readEscrowBalances([{ id: "a", name: "Pilot A", contractId: "C1" }], () => reader as never);
    expect(view.campaigns[0]).toMatchObject({ status: "unknown", escrowed: null, released: null });
    expect(view.totalEscrowed).toBeNull();
  });
});
