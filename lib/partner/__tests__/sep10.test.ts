import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair, Networks, TransactionBuilder, WebAuth } from "@stellar/stellar-sdk";
import { prisma, truncateAll } from "@/tests/helpers/db";
import {
  CHALLENGE_TIMEOUT_SECONDS,
  SEP10_ACTION,
  issueChallenge,
  sep10Config,
  verifyChallenge,
  type LoadSigners,
  type Sep10Config,
} from "@/lib/partner/sep10";

// Real database: single use is a property only the database can decide.

const SERVER = Keypair.random();
const ENV = {
  SEP10_SIGNING_SECRET: SERVER.secret(),
  NEXT_PUBLIC_APP_URL: "https://centient.work",
};
const ORIGINAL_NETWORK = process.env.STELLAR_NETWORK;

/** The partner's account doesn't exist on-chain: its own key must sign. */
const notOnChain: LoadSigners = async () => null;

function sign(xdr: string, passphrase: string, ...keys: Keypair[]): string {
  const tx = TransactionBuilder.fromXDR(xdr, passphrase);
  for (const k of keys) tx.sign(k);
  return tx.toXDR();
}

let cfg: Sep10Config;

beforeEach(async () => {
  process.env.STELLAR_NETWORK = "testnet";
  await truncateAll();
  cfg = sep10Config(ENV)!;
});

afterEach(() => {
  if (ORIGINAL_NETWORK === undefined) delete process.env.STELLAR_NETWORK;
  else process.env.STELLAR_NETWORK = ORIGINAL_NETWORK;
});

describe("sep10Config", () => {
  it("is off without a signing key, and names centient.work", () => {
    expect(sep10Config({})).toBeNull();
    expect(cfg.homeDomain).toBe("centient.work");
    expect(cfg.webAuthDomain).toBe("centient.work");
    expect(cfg.endpoint).toBe("https://centient.work/api/partner/auth");
    expect(cfg.keypair.publicKey()).toBe(SERVER.publicKey());
  });

  it("refuses a signing key that is a payout signer", () => {
    expect(() => sep10Config({ ...ENV, STELLAR_OPS_SIGNER_PUBLIC: SERVER.publicKey() })).toThrow(/SEP10_SIGNING_SECRET/);
    expect(() => sep10Config({ SEP10_SIGNING_SECRET: "not-a-seed" })).toThrow(/valid Stellar secret/);
  });
});

describe("challenge → signature → verified", () => {
  it("accepts the partner's signature once, and consumes the challenge", async () => {
    const partner = Keypair.random();
    const challenge = await issueChallenge(cfg, partner.publicKey());
    expect(challenge.network_passphrase).toBe(Networks.TESTNET);

    // It's a SEP-10 challenge from our key, for our domain.
    const read = WebAuth.readChallengeTx(challenge.transaction, SERVER.publicKey(), Networks.TESTNET, "centient.work", "centient.work");
    expect(read.clientAccountID).toBe(partner.publicKey());

    const signed = sign(challenge.transaction, Networks.TESTNET, partner);
    const result = await verifyChallenge(cfg, signed, { loadSigners: notOnChain });
    expect(result).toMatchObject({ ok: true, account: partner.publicKey() });
    expect(await prisma.walletNonce.count({ where: { action: SEP10_ACTION } })).toBe(0);
  });

  it("refuses a replay of an accepted challenge", async () => {
    const partner = Keypair.random();
    const signed = sign((await issueChallenge(cfg, partner.publicKey())).transaction, Networks.TESTNET, partner);
    expect((await verifyChallenge(cfg, signed, { loadSigners: notOnChain })).ok).toBe(true);
    expect(await verifyChallenge(cfg, signed, { loadSigners: notOnChain })).toEqual({
      ok: false,
      reason: "challenge_not_found",
    });
  });

  it("lets only one of two concurrent submissions through", async () => {
    const partner = Keypair.random();
    const signed = sign((await issueChallenge(cfg, partner.publicKey())).transaction, Networks.TESTNET, partner);
    const results = await Promise.all([
      verifyChallenge(cfg, signed, { loadSigners: notOnChain }),
      verifyChallenge(cfg, signed, { loadSigners: notOnChain }),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
  });

  it("refuses an expired challenge, with no grace period", async () => {
    const partner = Keypair.random();
    const signed = sign((await issueChallenge(cfg, partner.publicKey())).transaction, Networks.TESTNET, partner);
    const later = new Date(Date.now() + (CHALLENGE_TIMEOUT_SECONDS + 1) * 1000);
    expect(await verifyChallenge(cfg, signed, { loadSigners: notOnChain, now: later })).toEqual({
      ok: false,
      reason: "expired",
    });
    // Still unused, so the partner can sign the next one.
    expect(await prisma.walletNonce.count({ where: { action: SEP10_ACTION } })).toBe(1);
  });

  it("refuses a challenge signed for another network", async () => {
    const partner = Keypair.random();
    const challenge = await issueChallenge(cfg, partner.publicKey());
    // The partner's wallet signs as if on mainnet: the signature doesn't verify on testnet.
    const tx = TransactionBuilder.fromXDR(challenge.transaction, Networks.PUBLIC);
    tx.sign(partner);
    expect(await verifyChallenge(cfg, tx.toXDR(), { loadSigners: notOnChain })).toEqual({
      ok: false,
      reason: "bad_signature",
    });
  });

  it("refuses a challenge built for another network", async () => {
    const partner = Keypair.random();
    const mainnet = WebAuth.buildChallengeTx(SERVER, partner.publicKey(), "centient.work", 300, Networks.PUBLIC, "centient.work");
    const signed = sign(mainnet, Networks.PUBLIC, partner);
    expect(await verifyChallenge(cfg, signed, { loadSigners: notOnChain })).toEqual({
      ok: false,
      reason: "invalid_challenge",
    });
  });

  it("refuses a challenge another server key built, or for another domain", async () => {
    const partner = Keypair.random();
    for (const forged of [
      WebAuth.buildChallengeTx(Keypair.random(), partner.publicKey(), "centient.work", 300, Networks.TESTNET, "centient.work"),
      WebAuth.buildChallengeTx(SERVER, partner.publicKey(), "evil.example", 300, Networks.TESTNET, "centient.work"),
      WebAuth.buildChallengeTx(SERVER, partner.publicKey(), "centient.work", 300, Networks.TESTNET, "evil.example"),
    ]) {
      const signed = sign(forged, Networks.TESTNET, partner);
      expect(await verifyChallenge(cfg, signed, { loadSigners: notOnChain })).toEqual({
        ok: false,
        reason: "invalid_challenge",
      });
    }
  });

  it("refuses a challenge we built but never issued", async () => {
    const partner = Keypair.random();
    const unissued = WebAuth.buildChallengeTx(SERVER, partner.publicKey(), "centient.work", 300, Networks.TESTNET, "centient.work");
    expect(await verifyChallenge(cfg, sign(unissued, Networks.TESTNET, partner), { loadSigners: notOnChain })).toEqual({
      ok: false,
      reason: "challenge_not_found",
    });
  });

  it("refuses the wrong signer, and leaves the challenge for the real one", async () => {
    const partner = Keypair.random();
    const challenge = await issueChallenge(cfg, partner.publicKey());
    const forged = sign(challenge.transaction, Networks.TESTNET, Keypair.random());
    expect(await verifyChallenge(cfg, forged, { loadSigners: notOnChain })).toEqual({ ok: false, reason: "bad_signature" });
    const unsigned = challenge.transaction;
    expect(await verifyChallenge(cfg, unsigned, { loadSigners: notOnChain })).toEqual({ ok: false, reason: "bad_signature" });

    const real = sign(challenge.transaction, Networks.TESTNET, partner);
    expect((await verifyChallenge(cfg, real, { loadSigners: notOnChain })).ok).toBe(true);
  });

  it("hands out the live challenge again, so a stranger's request can't void the partner's", async () => {
    const partner = Keypair.random();
    const mine = await issueChallenge(cfg, partner.publicKey());
    const signed = sign(mine.transaction, Networks.TESTNET, partner);
    // Someone else asks for a challenge for the same public account meanwhile.
    const theirs = await issueChallenge(cfg, partner.publicKey());
    expect(theirs.transaction).toBe(mine.transaction);
    expect((await verifyChallenge(cfg, signed, { loadSigners: notOnChain })).ok).toBe(true);
  });

  it("replaces a challenge with under a minute left", async () => {
    const partner = Keypair.random();
    const old = await issueChallenge(cfg, partner.publicKey());
    await prisma.walletNonce.updateMany({
      where: { walletAddress: partner.publicKey(), action: SEP10_ACTION },
      data: { expiresAt: new Date(Date.now() + 30_000) },
    });
    const fresh = await issueChallenge(cfg, partner.publicKey());
    expect(fresh.transaction).not.toBe(old.transaction);
    expect(await prisma.walletNonce.count({ where: { walletAddress: partner.publicKey(), action: SEP10_ACTION } })).toBe(1);
    const stale = sign(old.transaction, Networks.TESTNET, partner);
    expect(await verifyChallenge(cfg, stale, { loadSigners: notOnChain })).toEqual({ ok: false, reason: "challenge_not_found" });
  });

  it("concurrent requests share one challenge", async () => {
    const partner = Keypair.random();
    const [a, b, c] = await Promise.all([1, 2, 3].map(() => issueChallenge(cfg, partner.publicKey())));
    expect(new Set([a.transaction, b.transaction, c.transaction]).size).toBe(1);
  });

  it("asks Horizon nothing for a challenge it doesn't hold, or past the caller's budget", async () => {
    const partner = Keypair.random();
    const lookups = vi.fn(notOnChain);
    const unissued = WebAuth.buildChallengeTx(SERVER, partner.publicKey(), "centient.work", 300, Networks.TESTNET, "centient.work");
    expect(await verifyChallenge(cfg, unissued, { loadSigners: lookups })).toEqual({ ok: false, reason: "challenge_not_found" });

    const issued = (await issueChallenge(cfg, partner.publicKey())).transaction;
    const blocked = await verifyChallenge(cfg, issued, { loadSigners: lookups, allow: async () => false });
    expect(blocked).toEqual({ ok: false, reason: "rate_limited" });
    expect(lookups).not.toHaveBeenCalled();

    // Within budget, an unsigned resubmission does reach the lookup, and is refused.
    expect(await verifyChallenge(cfg, issued, { loadSigners: lookups, allow: async () => true })).toEqual({
      ok: false,
      reason: "bad_signature",
    });
    expect(lookups).toHaveBeenCalledTimes(1);
  });

  it("checks an existing account's signers against its medium threshold", async () => {
    const partner = Keypair.random();
    const cosigner = Keypair.random();
    const twoOfTwo: LoadSigners = async () => ({
      threshold: 2,
      signers: [
        { key: partner.publicKey(), weight: 1, type: "ed25519_public_key" },
        { key: cosigner.publicKey(), weight: 1, type: "ed25519_public_key" },
      ],
    });
    const challenge = await issueChallenge(cfg, partner.publicKey());
    const one = sign(challenge.transaction, Networks.TESTNET, partner);
    expect(await verifyChallenge(cfg, one, { loadSigners: twoOfTwo })).toEqual({ ok: false, reason: "bad_signature" });
    const both = sign(challenge.transaction, Networks.TESTNET, partner, cosigner);
    expect((await verifyChallenge(cfg, both, { loadSigners: twoOfTwo })).ok).toBe(true);
  });

  it("refuses garbage", async () => {
    expect(await verifyChallenge(cfg, "AAAA", { loadSigners: notOnChain })).toEqual({ ok: false, reason: "invalid_challenge" });
  });
});
