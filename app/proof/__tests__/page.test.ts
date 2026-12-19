import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockLoad } = vi.hoisted(() => ({ mockLoad: vi.fn() }));
vi.mock("@/lib/proof", () => ({ loadProofData: mockLoad }));

import ProofPage from "../page";

const W1 = "GALICE00000000000000000000000000000000000000000000000AAAA";
const W2 = "GTEAM000000000000000000000000000000000000000000000000BBBB";

function payoutsView(count: number) {
  return {
    network: "testnet",
    account: "GPAYOUT0000000000000000000000000000000000000000000000CCCC",
    explorer: "https://stellar.expert/explorer/testnet",
    asset: { code: "USDC", issuer: "GISSUER" },
    horizon: { payouts: count + 1, units: String(count * 1_000_000 + 50_000_000), wallets: 2 },
    shown: { payouts: count, units: String(count * 1_000_000), wallets: 1 },
    excluded: {
      payouts: 1,
      units: "50000000",
      wallets: 1,
      list: [{ wallet: W2, category: "team", reason: "Team wallet", payouts: 1, units: "50000000" }],
    },
    payouts: Array.from({ length: count }, (_, i) => ({
      id: String(i),
      wallet: W1,
      units: 1_000_000n,
      at: "2026-12-14T01:02:00Z",
      tx: `abcdef${String(i).padStart(58, "0")}`,
    })),
    wallets: [{ wallet: W1, payouts: count, units: String(count * 1_000_000), first: "2026-12-01T00:00:00Z", last: "2026-12-14T01:02:00Z" }],
    syncedAt: "2026-12-14T02:00:00Z",
    cursor: "123",
    complete: true,
  };
}

beforeEach(() => {
  mockLoad.mockResolvedValue({
    payouts: payoutsView(60),
    payoutsError: null,
    escrow: {
      campaigns: [
        { campaign: "a", name: "Week 2 escrow pilot", contractId: "CDR5R7WRXXXXNIXUU", status: "closed", escrowed: "0", released: "10000000", funded: "20000000", returned: "10000000" },
      ],
      totalEscrowed: "0",
      totalReleased: "10000000",
    },
    escrowError: null,
  });
});

describe("proof page (#262)", () => {
  it("shows totals, the Horizon reconciliation, escrow balances and the exclusion list", async () => {
    const html = renderToStaticMarkup(await ProofPage({ searchParams: Promise.resolve({}) }));
    expect(html).toContain("Proof of payment");
    expect(html).toContain("6 USDC"); // 60 × 0.1
    expect(html).toMatch(/Horizon has 61 payouts totalling 11/);
    expect(html).toContain("Week 2 escrow pilot");
    expect(html).toContain("https://stellar.expert/explorer/testnet/contract/CDR5R7WRXXXXNIXUU");
    expect(html).toContain("Team wallet");
    expect(html).toContain(`https://stellar.expert/explorer/testnet/account/${W2}`);
    // 50 per page, each with wallet and tx links.
    expect(html.match(/data-testid="payout-row"/g)).toHaveLength(50);
    expect(html).toContain("https://stellar.expert/explorer/testnet/tx/abcdef");
    expect(html).toContain("Page 1 of 2");
  });

  it("serves the second page and falls back to page 1 for nonsense", async () => {
    const second = renderToStaticMarkup(await ProofPage({ searchParams: Promise.resolve({ page: "2" }) }));
    expect(second.match(/data-testid="payout-row"/g)).toHaveLength(10);
    const junk = renderToStaticMarkup(await ProofPage({ searchParams: Promise.resolve({ page: "99" }) }));
    expect(junk).toContain("Page 1 of 2");
  });

  it("says Horizon couldn't be read rather than showing zero", async () => {
    mockLoad.mockResolvedValueOnce({ payouts: null, payoutsError: "unavailable", escrow: null, escrowError: "unavailable" });
    const html = renderToStaticMarkup(await ProofPage({ searchParams: Promise.resolve({}) }));
    expect(html).toContain("couldn&#x27;t be read from Horizon");
    expect(html).not.toContain("Paid to contributors");
  });
});
