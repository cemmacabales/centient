import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { Account, Asset, Contract, Keypair, nativeToScVal, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { prisma, truncateAll } from "@/tests/helpers/db";
import { createPartnerCampaign, findOwnCampaign, viewCampaign, type ChainReader } from "@/lib/partner/campaigns";
import { checkSignedCall, WalletCallRefused } from "@/lib/stellar/escrow/wallet-call";
import { signPartnerToken } from "@/lib/partner/session";
import { GET as LIST, POST as CREATE } from "@/app/api/partner/campaigns/route";
import { GET as ONE } from "@/app/api/partner/campaigns/[id]/route";

const ESCROW = "CDR5R7WRYSOTL5SWFL66L3N5ZRKODU6K3NFRX4V4TNCXPTFDNLDNIXUU";
const saved = { ...process.env };

beforeEach(async () => {
  process.env.STELLAR_NETWORK = "testnet";
  process.env.ESCROW_CONTRACT_ID = ESCROW;
  process.env.STELLAR_USDC_ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
  await truncateAll();
  await prisma.partnerCampaign.deleteMany();
});
afterEach(() => {
  process.env = { ...saved };
});

const partner = Keypair.random();

describe("createPartnerCampaign", () => {
  it("records name, budget and cap against this escrow", async () => {
    const r = await createPartnerCampaign(partner.publicKey(), { name: " Photo labels ", budget: "50", trancheCap: "10.5" });
    expect(r.ok).toBe(true);
    const row = await prisma.partnerCampaign.findUniqueOrThrow({ where: { id: (r as { id: string }).id } });
    expect(row).toMatchObject({
      partnerAccount: partner.publicKey(),
      contractId: ESCROW,
      name: "Photo labels",
      budgetUnits: 500_000_000n,
      trancheCapUnits: 105_000_000n,
    });
  });

  it.each([
    [{ name: "", budget: "1", trancheCap: "1" }, "invalid_name"],
    [{ name: "x".repeat(81), budget: "1", trancheCap: "1" }, "invalid_name"],
    [{ name: "a", budget: "0", trancheCap: "1" }, "invalid_budget"],
    [{ name: "a", budget: "-5", trancheCap: "1" }, "invalid_budget"],
    [{ name: "a", budget: "1.123456789", trancheCap: "1" }, "invalid_budget"],
    [{ name: "a", budget: "100001", trancheCap: "1" }, "invalid_budget"],
    [{ name: "a", budget: "10", trancheCap: "11" }, "invalid_cap"],
    [{ name: "a", budget: "10", trancheCap: "0" }, "invalid_cap"],
  ])("refuses %o", async (input, error) => {
    expect(await createPartnerCampaign(partner.publicKey(), input)).toEqual({ ok: false, error });
  });
});

describe("the partner sees only its own campaigns", () => {
  it("finds its own, and not another partner's", async () => {
    const mine = (await createPartnerCampaign(partner.publicKey(), { name: "a", budget: "1", trancheCap: "1" })) as { id: string };
    const other = Keypair.random().publicKey();
    expect(await findOwnCampaign(partner.publicKey(), mine.id)).not.toBeNull();
    expect(await findOwnCampaign(other, mine.id)).toBeNull();
    expect(await findOwnCampaign(partner.publicKey(), "not-a-uuid")).toBeNull();

    const token = await signPartnerToken({ account: other, nonce: "n", issuer: "x" });
    const res = await ONE(new NextRequest(`http://localhost/api/partner/campaigns/${mine.id}`, { headers: { authorization: `Bearer ${token}` } }), {
      params: Promise.resolve({ id: mine.id }),
    });
    expect(res.status).toBe(404);
  });

  it("creates through the route with a SEP-10 session", async () => {
    const token = await signPartnerToken({ account: partner.publicKey(), nonce: "n", issuer: "x" });
    const res = await CREATE(
      new NextRequest("http://localhost/api/partner/campaigns", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ name: "Route made", budget: "5", trancheCap: "1" }),
      }),
      undefined,
    );
    expect(res.status).toBe(201);
    expect(await prisma.partnerCampaign.count({ where: { partnerAccount: partner.publicKey() } })).toBe(1);
    expect((await LIST(new NextRequest("http://localhost/api/partner/campaigns"), undefined)).status).toBe(401);
  });
});

describe("viewCampaign reads amounts from the contract", () => {
  const row = {
    id: "8a6f2c1e-4b7d-4e2a-9c3f-1d5e6f7a8b9c",
    name: "a",
    contractId: ESCROW,
    budgetUnits: 500_000_000n,
    trancheCapUnits: 100_000_000n,
    createdAt: new Date("2026-12-01T00:00:00Z"),
  };
  const chain = {
    funder: partner.publicKey(),
    tranche_cap: 100_000_000n,
    funded: 300_000_000n,
    released: 100_000_000n,
    returned: 0n,
    queued: 50_000_000n,
    queued_at: 1_800_000_000n,
    closed: false,
  };
  const reader = (c: typeof chain | null, fail = false): ChainReader => ({
    campaign: async () => {
      if (fail) throw new Error("rpc down");
      return c;
    },
    balance: async () => ({ escrowed: c!.funded - c!.released - c!.returned, released: c!.released }),
  });

  it("shows escrowed and released from balance(), and when the queued tranche can move", async () => {
    const v = await viewCampaign(row, reader(chain));
    expect(v).toMatchObject({
      status: "funded",
      escrowed: "200000000",
      released: "100000000",
      queued: "50000000",
      earliestRelease: new Date((1_800_000_000 + 86_400) * 1000).toISOString(),
    });
  });

  it("is not funded before the first fund, and closed after a reclaim", async () => {
    expect((await viewCampaign(row, reader(null))).status).toBe("not_funded");
    const closed = await viewCampaign(row, reader({ ...chain, queued: 0n, returned: 200_000_000n, closed: true }));
    expect(closed).toMatchObject({ status: "closed", escrowed: "0", earliestRelease: null });
  });

  it("says the amounts are unknown, not zero, when RPC can't be read", async () => {
    const v = await viewCampaign(row, reader(chain, true));
    expect(v.readError).toBeTruthy();
  });
});

describe("checkSignedCall submits only the exact call", () => {
  const campaign = "8a6f2c1e-4b7d-4e2a-9c3f-1d5e6f7a8b9c";
  const env = { ESCROW_CONTRACT_ID: ESCROW };

  function envelope(opts: { source?: Keypair; fn?: string; campaign?: string; contract?: string; signer?: Keypair | null } = {}) {
    const source = opts.source ?? partner;
    const tx = new TransactionBuilder(new Account(source.publicKey(), "1"), { fee: "100", networkPassphrase: Networks.TESTNET })
      .addOperation(
        new Contract(opts.contract ?? ESCROW).call(opts.fn ?? "reclaim", nativeToScVal(opts.campaign ?? campaign, { type: "string" })),
      )
      .setTimeout(60)
      .build();
    if (opts.signer !== null) tx.sign(opts.signer ?? source);
    return tx.toXDR();
  }

  it("accepts this campaign's reclaim, from and signed by the partner", () => {
    expect(() => checkSignedCall(envelope(), partner.publicKey(), { method: "reclaim", campaign }, env)).not.toThrow();
  });

  it.each([
    ["another account's transaction", { source: Keypair.random() }],
    ["another function", { fn: "refund" }],
    ["another campaign", { campaign: "00000000-0000-4000-8000-000000000000" }],
    ["another contract", { contract: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA" }],
    ["no signature", { signer: null }],
    ["someone else's signature", { signer: Keypair.random() }],
  ])("refuses %s", (_what, opts) => {
    expect(() => checkSignedCall(envelope(opts as never), partner.publicKey(), { method: "reclaim", campaign }, env)).toThrow(WalletCallRefused);
  });

  it("refuses a payment, an extra operation, and garbage", () => {
    const build = (ops: ReturnType<typeof Operation.payment>[]) => {
      const b = new TransactionBuilder(new Account(partner.publicKey(), "1"), { fee: "100", networkPassphrase: Networks.TESTNET });
      for (const op of ops) b.addOperation(op);
      const tx = b.setTimeout(60).build();
      tx.sign(partner);
      return tx.toXDR();
    };
    const pay = Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount: "1" });
    const reclaim = new Contract(ESCROW).call("reclaim", nativeToScVal(campaign, { type: "string" }));
    for (const xdr of [build([pay]), build([reclaim, pay]), "not-xdr"]) {
      expect(() => checkSignedCall(xdr, partner.publicKey(), { method: "reclaim", campaign }, env)).toThrow(WalletCallRefused);
    }
  });
});
