import { Keypair } from "@stellar/stellar-sdk";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ default: {} }));

import { approveSignerBaseline } from "../signer-baseline-approval";
import type { SignerSet } from "../stellar/signer-monitor";

const account = Keypair.random().publicKey();
const ops = Keypair.random().publicKey();
const policy = Keypair.random().publicKey();
const next = Keypair.random().publicKey();

const set = (a: string, b: string): SignerSet => ({
  masterWeight: 1,
  low: 2,
  med: 2,
  high: 2,
  signers: [
    { key: a, weight: 1 },
    { key: b, weight: 1 },
  ],
});

function fakeDb(existing: Record<string, unknown> | null) {
  const upsert = vi.fn(async () => ({}));
  const create = vi.fn(async () => ({}));
  const tx = {
    signerBaseline: { findUnique: vi.fn(async () => existing), upsert },
    signerBaselineApproval: { create },
  };
  const db = {
    signerBaseline: tx.signerBaseline,
    $transaction: vi.fn(async (run: (t: typeof tx) => unknown) => run(tx)),
  };
  return { db: db as never, upsert, create };
}

describe("approveSignerBaseline", () => {
  it("writes the first baseline and its log row in one transaction", async () => {
    const { db, upsert, create } = fakeDb(null);
    const result = await approveSignerBaseline(
      { role: "payout", account, current: set(ops, policy), approvedBy: "owner", note: "initial" },
      db,
    );
    expect(result).toEqual({ status: "approved", differences: [], first: true });
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({ account, role: "payout", approvedBy: "owner", note: "initial" }),
    });
  });

  it("logs the previous set when a rotation is approved", async () => {
    const stored = {
      account,
      role: "payout",
      masterWeight: 1,
      lowThreshold: 2,
      medThreshold: 2,
      highThreshold: 2,
      signers: set(ops, policy).signers,
    };
    const { db, create } = fakeDb(stored);
    const result = await approveSignerBaseline(
      { role: "payout", account, current: set(ops, next), approvedBy: "owner" },
      db,
    );
    expect(result.status).toBe("approved");
    if (result.status === "approved") expect(result.differences).toHaveLength(2);
    const data = (create.mock.calls[0] as unknown as [{ data: { previous: SignerSet } }])[0].data;
    expect(data.previous.signers.map((s) => s.key).sort()).toEqual([ops, policy].sort());
  });

  it("writes nothing when the ledger already matches", async () => {
    const stored = {
      role: "payout",
      masterWeight: 1,
      lowThreshold: 2,
      medThreshold: 2,
      highThreshold: 2,
      signers: set(ops, policy).signers,
    };
    const { db, upsert, create } = fakeDb(stored);
    const result = await approveSignerBaseline(
      { role: "payout", account, current: set(policy, ops), approvedBy: "owner" },
      db,
    );
    expect(result).toEqual({ status: "unchanged" });
    expect(upsert).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it("refuses a set one key controls, and a missing approver", async () => {
    const { db, upsert } = fakeDb(null);
    const weak = await approveSignerBaseline(
      { role: "payout", account, current: { ...set(ops, policy), masterWeight: 2 }, approvedBy: "owner" },
      db,
    );
    expect(weak.status).toBe("refused");
    const anonymous = await approveSignerBaseline(
      { role: "payout", account, current: set(ops, policy), approvedBy: "  " },
      db,
    );
    expect(anonymous.status).toBe("refused");
    expect(upsert).not.toHaveBeenCalled();
  });
});
