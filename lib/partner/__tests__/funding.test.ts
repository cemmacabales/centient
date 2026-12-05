import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { Account, Contract, Keypair, nativeToScVal, Networks, TransactionBuilder } from "@stellar/stellar-sdk";

const chain = vi.hoisted(() => ({ campaign: vi.fn(), wallet: vi.fn() }));
vi.mock("@/lib/stellar/escrow", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/stellar/escrow")>()),
  readCampaign: chain.campaign,
}));
vi.mock("@/lib/stellar/config", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/stellar/config")>();
  return { ...real, server: () => ({ loadAccount: chain.wallet }) };
});

import { checkFunding, parseAmount, partnerFundingEnabled, refusalFromSimulation } from "@/lib/partner/funding";
import { EscrowError } from "@/lib/stellar/escrow";
import { checkSignedCall, WalletCallRefused } from "@/lib/stellar/escrow/wallet-call";
import { signPartnerToken } from "@/lib/partner/session";
import { POST as SUBMIT } from "@/app/api/partner/campaigns/[id]/fund/submit/route";

const ESCROW = "CDR5R7WRYSOTL5SWFL66L3N5ZRKODU6K3NFRX4V4TNCXPTFDNLDNIXUU";
const ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const partner = Keypair.random();
const row = { id: "8a6f2c1e-4b7d-4e2a-9c3f-1d5e6f7a8b9c", contractId: ESCROW, budgetUnits: 100_000_000n };
const saved = { ...process.env };

const usdcLine = (balance: string) => ({ asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: ISSUER, balance });

beforeEach(() => {
  process.env.STELLAR_NETWORK = "testnet";
  process.env.STELLAR_USDC_ISSUER = ISSUER;
  process.env.ESCROW_CONTRACT_ID = ESCROW;
  process.env.ESCROW_PARTNER_FUNDING = "on";
  chain.campaign.mockResolvedValue(null);
  chain.wallet.mockResolvedValue({ balances: [{ asset_type: "native", balance: "100" }, usdcLine("5.0000000")] });
});
afterEach(() => {
  process.env = { ...saved };
  vi.clearAllMocks();
});

describe("partner funding stays off until M2-T1 is closed", () => {
  it("is off unless ESCROW_PARTNER_FUNDING=on", async () => {
    expect(partnerFundingEnabled({})).toBe(false);
    expect(partnerFundingEnabled({ ESCROW_PARTNER_FUNDING: "true" })).toBe(false);
    delete process.env.ESCROW_PARTNER_FUNDING;
    expect(await checkFunding(partner.publicKey(), row, 1n)).toEqual({ ok: false, reason: "funding_off" });
    expect(chain.wallet).not.toHaveBeenCalled();
  });
});

describe("checkFunding refuses before Varial is asked to sign", () => {
  it("accepts a funded wallet with a trustline, within the budget", async () => {
    expect(await checkFunding(partner.publicKey(), row, 10_000_000n)).toEqual({ ok: true, amount: 10_000_000n });
  });

  it("refuses a missing account, a missing trustline and too little USDC", async () => {
    chain.wallet.mockRejectedValueOnce({ response: { status: 404 } });
    expect(await checkFunding(partner.publicKey(), row, 1n)).toEqual({ ok: false, reason: "no_account" });
    chain.wallet.mockResolvedValueOnce({ balances: [{ asset_type: "native", balance: "100" }] });
    expect(await checkFunding(partner.publicKey(), row, 1n)).toEqual({ ok: false, reason: "no_trustline" });
    chain.wallet.mockResolvedValueOnce({ balances: [usdcLine("0.5000000")] });
    expect(await checkFunding(partner.publicKey(), row, 10_000_000n)).toEqual({ ok: false, reason: "insufficient_usdc" });
  });

  it("refuses a bad amount, a closed campaign, and more than the remaining budget", async () => {
    expect(await checkFunding(partner.publicKey(), row, parseAmount("0"))).toEqual({ ok: false, reason: "invalid_amount" });
    expect(parseAmount("1.12345678")).toBeNull();
    chain.campaign.mockResolvedValueOnce({ closed: true, funded: 0n });
    expect(await checkFunding(partner.publicKey(), row, 1n)).toEqual({ ok: false, reason: "campaign_closed" });
    chain.campaign.mockResolvedValueOnce({ closed: false, funded: 95_000_000n });
    expect(await checkFunding(partner.publicKey(), row, 10_000_000n)).toEqual({ ok: false, reason: "above_budget" });
  });

  it("maps the USDC contract's refusals in simulation", () => {
    expect(refusalFromSimulation(new EscrowError("fund", "contract error #13", { contractCode: 13 }))).toBe("no_trustline");
    expect(refusalFromSimulation(new EscrowError("fund", "contract error #10", { contractCode: 10 }))).toBe("insufficient_usdc");
    expect(refusalFromSimulation(new EscrowError("fund", "CampaignClosed", { contractCode: 4 }))).toBe("campaign_closed");
    expect(refusalFromSimulation(new Error("x"))).toBeNull();
  });
});

describe("the signed fund must be exactly what was built", () => {
  const env = { ESCROW_CONTRACT_ID: ESCROW };
  const call = { method: "fund" as const, campaign: row.id, amount: 10_000_000n, trancheCap: 5_000_000n };

  function fundXdr(amount: bigint, cap: bigint, funder = partner.publicKey()) {
    const tx = new TransactionBuilder(new Account(partner.publicKey(), "1"), { fee: "100", networkPassphrase: Networks.TESTNET })
      .addOperation(
        new Contract(ESCROW).call(
          "fund",
          nativeToScVal(row.id, { type: "string" }),
          nativeToScVal(funder, { type: "address" }),
          nativeToScVal(amount, { type: "i128" }),
          nativeToScVal(cap, { type: "i128" }),
        ),
      )
      .setTimeout(60)
      .build();
    tx.sign(partner);
    return tx.toXDR();
  }

  it("accepts the built amount and cap", () => {
    expect(() => checkSignedCall(fundXdr(10_000_000n, 5_000_000n), partner.publicKey(), call, env)).not.toThrow();
  });

  it.each([
    ["a changed amount", () => fundXdr(20_000_000n, 5_000_000n)],
    ["a changed cap", () => fundXdr(10_000_000n, 50_000_000n)],
    ["another funder", () => fundXdr(10_000_000n, 5_000_000n, Keypair.random().publicKey())],
  ])("refuses %s", (_what, xdr) => {
    expect(() => checkSignedCall(xdr(), partner.publicKey(), call, env)).toThrow(WalletCallRefused);
  });

  it("the submit route refuses while funding is off, writing nothing", async () => {
    delete process.env.ESCROW_PARTNER_FUNDING;
    const token = await signPartnerToken({ account: partner.publicKey(), nonce: "n", issuer: "x" });
    const res = await SUBMIT(
      new NextRequest(`http://localhost/api/partner/campaigns/${row.id}/fund/submit`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ xdr: fundXdr(10_000_000n, 5_000_000n), amount: "1" }),
      }),
      { params: Promise.resolve({ id: row.id }) },
    );
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "funding_off" });
  });
});

describe("a fund whose outcome isn't known yet", () => {
  const signedTx = () => {
    const tx = new TransactionBuilder(new Account(partner.publicKey(), "1"), { fee: "100", networkPassphrase: Networks.TESTNET })
      .addOperation(new Contract(ESCROW).call("reclaim", nativeToScVal(row.id, { type: "string" })))
      .setTimeout(60)
      .build();
    tx.sign(partner);
    return tx;
  };

  it("surfaces as unconfirmed with its hash when it isn't confirmed in time", async () => {
    const { submitWalletCall, WalletCallUnconfirmed } = await import("@/lib/stellar/escrow/wallet-call");
    vi.useFakeTimers();
    try {
      const tx = signedTx();
      const server = {
        sendTransaction: vi.fn(async () => ({ status: "PENDING", hash: tx.hash().toString("hex") })),
        getTransaction: vi.fn(async () => ({ status: "NOT_FOUND" })),
      };
      const done = submitWalletCall(tx, "fund", server as never).catch((e) => e);
      await vi.advanceTimersByTimeAsync(61_000);
      const error = await done;
      expect(error).toBeInstanceOf(WalletCallUnconfirmed);
      expect(error.hash).toBe(tx.hash().toString("hex"));
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the hash when RPC's answer to the send is lost, and finds the transaction by it", async () => {
    const { submitWalletCall, WalletCallUnconfirmed } = await import("@/lib/stellar/escrow/wallet-call");
    const tx = signedTx();
    const hash = tx.hash().toString("hex");
    const landed = {
      sendTransaction: vi.fn(async () => {
        throw new Error("socket hang up");
      }),
      getTransaction: vi.fn(async (h: string) => (h === hash ? { status: "SUCCESS", ledger: 7, returnValue: undefined } : { status: "NOT_FOUND" })),
    };
    expect(await submitWalletCall(tx, "fund", landed as never)).toMatchObject({ hash, ledger: 7 });

    vi.useFakeTimers();
    try {
      const lost = { sendTransaction: landed.sendTransaction, getTransaction: vi.fn(async () => { throw new Error("timeout"); }) };
      const done = submitWalletCall(tx, "fund", lost as never).catch((e) => e);
      await vi.advanceTimersByTimeAsync(61_000);
      const error = await done;
      expect(error).toBeInstanceOf(WalletCallUnconfirmed);
      expect(error.hash).toBe(hash);
    } finally {
      vi.useRealTimers();
    }
  });
});
