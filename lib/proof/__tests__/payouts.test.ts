import { Keypair } from "@stellar/stellar-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PROOF_EXCLUSIONS, proofExclusions } from "../exclusions";
import {
  buildProofView,
  syncPayoutHistory,
  toProofPayouts,
  type HorizonPayment,
  type PayoutFilter,
  type PayoutHistory,
} from "../payouts";

const account = Keypair.random().publicKey();
const issuer = Keypair.random().publicKey();
const alice = Keypair.random().publicKey();
const bob = Keypair.random().publicKey();
const team = PROOF_EXCLUSIONS[0].wallet;
const filter: PayoutFilter = { account, usdcCode: "USDC", usdcIssuer: issuer };

let seq = 0;
function pay(to: string, amount: string, extra: Partial<HorizonPayment> = {}): HorizonPayment {
  seq += 1;
  return {
    id: String(seq),
    paging_token: String(1000 + seq),
    type: "payment",
    created_at: `2026-12-0${(seq % 9) + 1}T00:00:00Z`,
    transaction_hash: `tx${seq}`,
    transaction_successful: true,
    asset_type: "credit_alphanum4",
    asset_code: "USDC",
    asset_issuer: issuer,
    from: account,
    to,
    amount,
    ...extra,
  };
}

afterEach(() => vi.restoreAllMocks());

describe("toProofPayouts", () => {
  it("keeps successful USDC payments the payout account sent, in exact units", () => {
    const records = [
      pay(alice, "0.1000000"),
      pay(alice, "1.5000000", { from: alice, to: account }), // a refill into the account
      pay(bob, "2.0000000", { asset_code: "XLM" }),
      pay(bob, "2.0000000", { asset_issuer: Keypair.random().publicKey() }), // a fake USDC
      pay(bob, "3.0000000", { transaction_successful: false }),
      pay(bob, "1.0000000", { type: "create_account" }),
      pay(bob, "0.0500001"),
    ];
    const out = toProofPayouts(records, filter);
    expect(out.map((p) => [p.wallet, p.units])).toEqual([
      [alice, 1_000_000n],
      [bob, 500_001n],
    ]);
  });
});

describe("syncPayoutHistory", () => {
  const empty: PayoutHistory = { account, payouts: [], cursor: null, syncedAt: 0, complete: false };

  it("pages forward from the cursor and stops at a short page", async () => {
    const page1 = Array.from({ length: 200 }, () => pay(alice, "0.1000000"));
    const page2 = [pay(bob, "0.2000000")];
    const urls: string[] = [];
    const fetchPage = vi.fn(async (url: string) => {
      urls.push(url);
      return { records: urls.length === 1 ? page1 : page2 };
    });
    const h = await syncPayoutHistory(empty, filter, { fetchPage, horizon: "https://h", now: 5 });
    expect(h.payouts).toHaveLength(201);
    expect(h.complete).toBe(true);
    expect(h.cursor).toBe(page2[0].paging_token);
    expect(urls[0]).not.toContain("cursor=");
    expect(urls[1]).toContain(`cursor=${page1[199].paging_token}`);

    // The next sync asks only for what's new.
    const again = await syncPayoutHistory(h, filter, {
      fetchPage: async (url) => {
        expect(url).toContain(`cursor=${page2[0].paging_token}`);
        return { records: [] };
      },
      horizon: "https://h",
    });
    expect(again.payouts).toHaveLength(201);
    expect(again.cursor).toBe(h.cursor);
  });

  it("keeps what it read before an error and says it's incomplete", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const page1 = Array.from({ length: 200 }, () => pay(alice, "0.1000000"));
    let calls = 0;
    const h = await syncPayoutHistory(empty, filter, {
      horizon: "https://h",
      fetchPage: async () => {
        calls += 1;
        if (calls === 1) return { records: page1 };
        throw new Error("horizon_504");
      },
    });
    expect(h.payouts).toHaveLength(200);
    expect(h.complete).toBe(false);
    expect(h.cursor).toBe(page1[199].paging_token);
  });
});

describe("buildProofView", () => {
  const history = (payouts: HorizonPayment[]): PayoutHistory => ({
    account,
    payouts: toProofPayouts(payouts, filter),
    cursor: payouts.at(-1)?.paging_token ?? null,
    syncedAt: 0,
    complete: true,
  });

  it("splits Horizon into shown and excluded, and the two add up exactly", () => {
    const view = buildProofView(
      history([pay(alice, "0.1000000"), pay(alice, "0.2000000"), pay(bob, "1.2345678"), pay(team, "5.0000000")]),
      filter,
      {},
    );
    expect(view.horizon).toEqual({ payouts: 4, units: "65345678", wallets: 3 });
    expect(view.shown).toEqual({ payouts: 3, units: "15345678", wallets: 2 });
    expect(view.excluded).toMatchObject({ payouts: 1, units: "50000000", wallets: 1 });
    expect(BigInt(view.shown.units) + BigInt(view.excluded.units)).toBe(BigInt(view.horizon.units));
    expect(view.shown.payouts + view.excluded.payouts).toBe(view.horizon.payouts);
    // Newest first, and no excluded wallet on the list.
    expect(view.payouts.map((p) => p.wallet)).toEqual([bob, alice, alice]);
    expect(view.wallets.map((w) => w.wallet)).toEqual([bob, alice]);
    // Every published exclusion appears, with its own excluded total.
    expect(view.excluded.list).toHaveLength(PROOF_EXCLUSIONS.length);
    expect(view.excluded.list.find((e) => e.wallet === team)).toMatchObject({ payouts: 1, units: "50000000" });
  });

  it("also leaves off the cold reserve and wallets added by setting", () => {
    const cold = Keypair.random().publicKey();
    const view = buildProofView(history([pay(alice, "1.0000000"), pay(bob, "1.0000000"), pay(cold, "9.0000000")]), filter, {
      PROOF_EXCLUDED_WALLETS: `${bob}, not-a-key`,
      STELLAR_COLD_RESERVE_ACCOUNT: cold,
    });
    expect(view.shown.wallets).toBe(1);
    expect(view.excluded.payouts).toBe(2);
    expect(view.excluded.list.map((e) => e.wallet)).toEqual(expect.arrayContaining([bob, cold]));
  });
});

describe("proofExclusions", () => {
  it("publishes valid, unique addresses with a reason and no person's name", () => {
    const list = proofExclusions({});
    expect(new Set(list.map((e) => e.wallet)).size).toBe(list.length);
    for (const e of list) {
      expect(Keypair.fromPublicKey(e.wallet).publicKey()).toBe(e.wallet);
      expect(e.reason.length).toBeGreaterThan(3);
    }
  });
});
