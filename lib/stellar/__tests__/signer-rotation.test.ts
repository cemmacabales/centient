import { Account, Keypair, Networks, Operation, TransactionBuilder, type Transaction } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import {
  buildRotationTx,
  envelopeProblems,
  rotationProblems,
  signRotationTx,
  signatureReport,
  summarizeRotationTx,
  type CurrentSigners,
  type RotationPlan,
} from "../signer-rotation";

const master = Keypair.random();
const ops = Keypair.random();
const policyOld = Keypair.random();
const policyNew = Keypair.random();
const fee = Keypair.random();
const stranger = Keypair.random();

const current: CurrentSigners = {
  masterWeight: 1,
  high: 2,
  signers: [
    { key: ops.publicKey(), weight: 1 },
    { key: policyOld.publicKey(), weight: 1 },
  ],
};
const plan: RotationPlan = { account: master.publicKey(), oldKey: policyOld.publicKey(), newKey: policyNew.publicKey() };

function build(): Transaction {
  return buildRotationTx({
    feeAccount: new Account(fee.publicKey(), "100"),
    plan,
    networkPassphrase: Networks.TESTNET,
    nowSeconds: 1_700_000_000,
  });
}

describe("rotationProblems", () => {
  it("accepts swapping the policy key of a 2-of-3", () => {
    expect(rotationProblems(plan, current)).toEqual([]);
  });

  it("refuses an old key that isn't a signer, a new key that already is, and the master", () => {
    expect(rotationProblems({ ...plan, oldKey: stranger.publicKey() }, current)).toContain(
      "the old key is not an active signer of the account",
    );
    expect(rotationProblems({ ...plan, newKey: ops.publicKey() }, current)).toContain(
      "the new key is already a signer of the account",
    );
    expect(rotationProblems({ ...plan, oldKey: master.publicKey() }, current).length).toBeGreaterThan(0);
    expect(rotationProblems({ ...plan, newKey: "nope" }, current)).toEqual(["new key is not a valid G… public key"]);
  });

  it("refuses a swap that would leave one key in control", () => {
    expect(rotationProblems(plan, { ...current, masterWeight: 2 })).toContain(
      "after the swap a single key would reach the high threshold",
    );
  });
});

describe("buildRotationTx", () => {
  it("pays fees from a separate account and swaps the key on the multisig account, time-bounded", () => {
    const tx = build();
    const s = summarizeRotationTx(tx);
    expect(s.feeAccount).toBe(fee.publicKey());
    expect(s.sequence).toBe("101");
    expect(s.maxTime).toBe(String(1_700_000_000 + 24 * 3600));
    expect(s.operations).toEqual([
      { source: master.publicKey(), signer: policyNew.publicKey(), weight: 1 },
      { source: master.publicKey(), signer: policyOld.publicKey(), weight: 0 },
    ]);
  });

  it("refuses the multisig account as the fee source", () => {
    expect(() =>
      buildRotationTx({ feeAccount: new Account(master.publicKey(), "1"), plan, networkPassphrase: Networks.TESTNET }),
    ).toThrow(/fee account must not be the multisig account/);
  });
});

describe("signatures", () => {
  it("is ready only with the fee account and two multisig signatures, and survives an XDR round trip", () => {
    const tx = build();
    const allowed = [fee.publicKey(), master.publicKey(), ops.publicKey(), policyOld.publicKey()];
    signRotationTx(tx, fee, allowed);
    expect(signatureReport(tx, plan, current)).toMatchObject({ feeSigned: true, multisigWeight: 0, ready: false });
    signRotationTx(tx, ops, allowed);
    expect(signatureReport(tx, plan, current)).toMatchObject({ multisigWeight: 1, ready: false });

    // Offline hand-off: the envelope travels as XDR between signers.
    const moved = TransactionBuilder.fromXDR(tx.toXDR(), Networks.TESTNET) as Transaction;
    signRotationTx(moved, master, allowed);
    const report = signatureReport(moved, plan, current);
    expect(report.multisigSigners.sort()).toEqual([master.publicKey(), ops.publicKey()].sort());
    expect(report).toMatchObject({ feeSigned: true, multisigWeight: 2, ready: true });
  });

  it("refuses a stranger's key and a second signature from the same key", () => {
    const tx = build();
    const allowed = [fee.publicKey(), ops.publicKey()];
    expect(() => signRotationTx(tx, stranger, allowed)).toThrow(/neither the fee account nor a current signer/);
    signRotationTx(tx, ops, allowed);
    expect(() => signRotationTx(tx, ops, allowed)).toThrow(/already signed/);
  });

  it("doesn't count a signature from a key that's no longer a signer", () => {
    const tx = build();
    signRotationTx(tx, fee, [fee.publicKey()]);
    signRotationTx(tx, policyNew, [policyNew.publicKey()]);
    signRotationTx(tx, ops, [ops.publicKey()]);
    expect(signatureReport(tx, plan, current)).toMatchObject({ multisigWeight: 1, ready: false });
  });
});

describe("envelopeProblems", () => {
  const now = 1_700_000_000;
  const swap = (b: TransactionBuilder) =>
    b
      .addOperation(Operation.setOptions({ source: plan.account, signer: { ed25519PublicKey: plan.newKey, weight: 1 } }))
      .addOperation(Operation.setOptions({ source: plan.account, signer: { ed25519PublicKey: plan.oldKey, weight: 0 } }));
  const builder = (source: string, timebounds: { minTime: number; maxTime: number }, fee = "1000") =>
    new TransactionBuilder(new Account(source, "5"), { fee, networkPassphrase: Networks.TESTNET, timebounds });

  it("accepts the envelope buildRotationTx makes", () => {
    expect(envelopeProblems(build(), plan, now)).toEqual([]);
  });

  it("refuses an envelope sourced from the multisig account", () => {
    const tx = swap(builder(master.publicKey(), { minTime: 0, maxTime: now + 3600 })).build();
    expect(envelopeProblems(tx, plan, now).join()).toMatch(/source is the multisig account/);
  });

  it("refuses an unbounded, a too-long and an expired envelope", () => {
    const unbounded = swap(builder(fee.publicKey(), { minTime: 0, maxTime: 0 })).build();
    expect(envelopeProblems(unbounded, plan, now).join()).toMatch(/no expiry/);
    const long = swap(builder(fee.publicKey(), { minTime: 0, maxTime: now + 30 * 86400 })).build();
    expect(envelopeProblems(long, plan, now).join()).toMatch(/more than 7 days/);
    expect(envelopeProblems(build(), plan, now + 2 * 86400).join()).toMatch(/expired/);
  });

  it("refuses a high fee and any operation beyond the plan's swap", () => {
    const pricey = swap(builder(fee.publicKey(), { minTime: 0, maxTime: now + 3600 }, "1000000")).build();
    expect(envelopeProblems(pricey, plan, now).join()).toMatch(/fee/);
    const extra = swap(builder(fee.publicKey(), { minTime: 0, maxTime: now + 3600 }))
      .addOperation(Operation.setOptions({ source: plan.account, masterWeight: 2 }))
      .build();
    expect(envelopeProblems(extra, plan, now).join()).toMatch(/operations aren't exactly/);
    const sneaky = builder(fee.publicKey(), { minTime: 0, maxTime: now + 3600 })
      .addOperation(Operation.setOptions({ source: plan.account, signer: { ed25519PublicKey: plan.newKey, weight: 1 }, lowThreshold: 1 }))
      .addOperation(Operation.setOptions({ source: plan.account, signer: { ed25519PublicKey: plan.oldKey, weight: 0 } }))
      .build();
    expect(envelopeProblems(sneaky, plan, now).join()).toMatch(/operations aren't exactly/);
  });
});
