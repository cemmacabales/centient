import { Keypair, Networks, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it, vi } from "vitest";
import { StellarRpcError, readAccountSigners, type AccountSignerSet } from "../rpc";
import {
  checkSignerSets,
  diffSignerSets,
  signerMonitorAlerts,
  weakSignerSetReasons,
  type SignerBaselineRecord,
  type SignerSet,
} from "../signer-monitor";

const payout = Keypair.random().publicKey();
const cold = Keypair.random().publicKey();
const ops = Keypair.random().publicKey();
const policy = Keypair.random().publicKey();
const coldOps = Keypair.random().publicKey();
const coldPolicy = Keypair.random().publicKey();
const attacker = Keypair.random().publicKey();

const env = { STELLAR_PLATFORM_ACCOUNT: payout, STELLAR_COLD_RESERVE_ACCOUNT: cold };

function twoOfThree(a: string, b: string): SignerSet {
  return {
    masterWeight: 1,
    low: 2,
    med: 2,
    high: 2,
    signers: [
      { key: a, weight: 1 },
      { key: b, weight: 1 },
    ].sort((x, y) => (x.key < y.key ? -1 : 1)),
  };
}

function live(account: string, set: SignerSet): AccountSignerSet {
  return { account, ...set, lastModifiedLedger: 100, latestLedger: 200 };
}

function baseline(account: string, role: "payout" | "cold_reserve", set: SignerSet): SignerBaselineRecord {
  return { account, role, ...set, approvedBy: "owner", approvedAt: "2026-12-14T00:00:00.000Z" };
}

const baselines = async () => [
  baseline(payout, "payout", twoOfThree(ops, policy)),
  baseline(cold, "cold_reserve", twoOfThree(coldOps, coldPolicy)),
];

describe("diffSignerSets", () => {
  it("is empty for the same set in any order", () => {
    const set = twoOfThree(ops, policy);
    expect(diffSignerSets(set, { ...set, signers: [...set.signers].reverse() })).toEqual([]);
  });

  it("names added, removed and reweighted signers and threshold changes", () => {
    const before = twoOfThree(ops, policy);
    const after: SignerSet = {
      masterWeight: 2,
      low: 1,
      med: 2,
      high: 3,
      signers: [
        { key: ops, weight: 2 },
        { key: attacker, weight: 1 },
      ],
    };
    const diff = diffSignerSets(before, after);
    expect(diff).toContain("master weight 1 → 2");
    expect(diff).toContain("low threshold 2 → 1");
    expect(diff).toContain("high threshold 2 → 3");
    expect(diff.some((d) => d.startsWith("signer added"))).toBe(true);
    expect(diff.some((d) => d.startsWith("signer removed"))).toBe(true);
    expect(diff.some((d) => d.includes("weight 1 → 2") && d.startsWith("signer "))).toBe(true);
  });
});

describe("weakSignerSetReasons", () => {
  it("accepts a 2-of-3", () => {
    expect(weakSignerSetReasons(twoOfThree(ops, policy))).toEqual([]);
  });

  it("refuses a set one key controls", () => {
    expect(weakSignerSetReasons({ ...twoOfThree(ops, policy), masterWeight: 2 })).not.toEqual([]);
    expect(weakSignerSetReasons({ ...twoOfThree(ops, policy), med: 1 })).not.toEqual([]);
  });
});

describe("checkSignerSets", () => {
  it("is ok when both accounts match their baselines", async () => {
    const read = vi.fn(async (account: string) =>
      live(account, account === payout ? twoOfThree(policy, ops) : twoOfThree(coldOps, coldPolicy)),
    );
    const checks = await checkSignerSets({ env, read, loadBaselines: baselines });
    expect(checks.map((c) => c.status)).toEqual(["ok", "ok"]);
    expect(signerMonitorAlerts(checks)).toEqual([]);
  });

  it("flags a changed signer set and pages (fixture: a signer swapped)", async () => {
    const read = async (account: string) =>
      live(account, account === payout ? twoOfThree(ops, attacker) : twoOfThree(coldOps, coldPolicy));
    const checks = await checkSignerSets({ env, read, loadBaselines: baselines });
    expect(checks[0]).toMatchObject({ role: "payout", status: "changed" });
    expect(checks[0].differences.length).toBe(2);
    expect(checks[1].status).toBe("ok");
    const alerts = signerMonitorAlerts(checks);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ key: "signer-set-changed:payout", severity: "PAGE" });
  });

  it("reports an RPC failure as unknown, never ok", async () => {
    const read = async () => {
      throw new StellarRpcError("timeout", "getLedgerEntries", "timed out", { retryable: true });
    };
    const checks = await checkSignerSets({ env, read, loadBaselines: baselines });
    expect(checks.map((c) => c.status)).toEqual(["unknown", "unknown"]);
    expect(checks[0].reason).toBe("rpc_timeout");
    expect(signerMonitorAlerts(checks).map((a) => a.key)).toEqual([
      "signer-monitor-unknown:payout",
      "signer-monitor-unknown:cold_reserve",
    ]);
  });

  it("reports a missing account and an unreadable baseline store as unknown", async () => {
    const gone = await checkSignerSets({ env, read: async () => null, loadBaselines: baselines });
    expect(gone[0]).toMatchObject({ status: "unknown", reason: "account_not_found" });

    const noStore = await checkSignerSets({
      env,
      read: async (account) => live(account, twoOfThree(ops, policy)),
      loadBaselines: async () => {
        throw new Error("db down");
      },
    });
    expect(noStore.map((c) => c.status)).toEqual(["unknown", "unknown"]);
    expect(noStore[0].reason).toBe("baseline_unavailable");
  });

  it("reports a malformed account setting as unknown, not unconfigured", async () => {
    const read = vi.fn();
    const checks = await checkSignerSets({
      env: { STELLAR_PLATFORM_ACCOUNT: payout, STELLAR_COLD_RESERVE_ACCOUNT: "GTYPO" },
      read: async (account) => live(account, twoOfThree(ops, policy)),
      loadBaselines: baselines,
    });
    expect(checks[1]).toMatchObject({ role: "cold_reserve", status: "unknown", reason: "invalid_account_setting" });
    expect(signerMonitorAlerts(checks).map((a) => a.key)).toContain("signer-monitor-unknown:cold_reserve");
    expect(read).not.toHaveBeenCalled();
  });

  it("says no_baseline before one is approved, and unconfigured without an address", async () => {
    const checks = await checkSignerSets({
      env: { STELLAR_PLATFORM_ACCOUNT: payout },
      read: async (account) => live(account, twoOfThree(ops, policy)),
      loadBaselines: async () => [],
    });
    expect(checks.map((c) => c.status)).toEqual(["no_baseline", "unconfigured"]);
    expect(signerMonitorAlerts(checks).map((a) => a.severity)).toEqual(["WARN"]);
  });
});

const testnet = async () => ({ friendbotUrl: "", passphrase: Networks.TESTNET as string, protocolVersion: "23" });
const opts = { timeoutMs: 1000, env: {}, expectedPassphrase: Networks.TESTNET };

describe("readAccountSigners", () => {
  function accountEntry(set: SignerSet) {
    const entry = new xdr.AccountEntry({
      accountId: Keypair.fromPublicKey(payout).xdrAccountId(),
      balance: xdr.Int64.fromString("100000000"),
      seqNum: xdr.Int64.fromString("1"),
      numSubEntries: set.signers.length,
      inflationDest: null,
      flags: 0,
      homeDomain: "",
      thresholds: Buffer.from([set.masterWeight, set.low, set.med, set.high]),
      signers: set.signers.map(
        (s) =>
          new xdr.Signer({
            key: xdr.SignerKey.signerKeyTypeEd25519(Keypair.fromPublicKey(s.key).rawPublicKey()),
            weight: s.weight,
          }),
      ),
      ext: new xdr.AccountEntryExt(0),
    });
    return xdr.LedgerEntryData.account(entry);
  }

  it("decodes signers and thresholds from getLedgerEntries", async () => {
    const set = twoOfThree(ops, policy);
    const transport = {
      getNetwork: testnet,
      getLedgerEntries: vi.fn(async () => ({
        latestLedger: 500,
        entries: [{ key: {} as xdr.LedgerKey, val: accountEntry(set), lastModifiedLedgerSeq: 400 }],
      })),
    };
    const read = await readAccountSigners(payout, { transport, ...opts });
    expect(read).toEqual({ account: payout, ...set, lastModifiedLedger: 400, latestLedger: 500 });
    const [key] = transport.getLedgerEntries.mock.calls[0] as unknown as [xdr.LedgerKey];
    expect(key.switch().name).toBe("account");
  });

  it("resolves null for an account that doesn't exist", async () => {
    const transport = { getNetwork: testnet, getLedgerEntries: async () => ({ latestLedger: 500, entries: [] }) };
    expect(await readAccountSigners(payout, { transport, ...opts })).toBeNull();
  });

  it("refuses an endpoint on another network before reading the account", async () => {
    const getLedgerEntries = vi.fn();
    const transport = {
      getNetwork: async () => ({ friendbotUrl: "", passphrase: Networks.PUBLIC as string, protocolVersion: "23" }),
      getLedgerEntries,
    };
    await expect(readAccountSigners(payout, { transport, ...opts })).rejects.toMatchObject({ code: "wrong_network" });
    expect(getLedgerEntries).not.toHaveBeenCalled();
  });

  it("maps a transport failure onto a StellarRpcError", async () => {
    const transport = {
      getNetwork: testnet,
      getLedgerEntries: async () => {
        throw Object.assign(new Error("bad"), { response: { status: 503 } });
      },
    };
    await expect(readAccountSigners(payout, { transport, ...opts })).rejects.toMatchObject({
      name: "StellarRpcError",
      code: "http",
    });
  });
});
