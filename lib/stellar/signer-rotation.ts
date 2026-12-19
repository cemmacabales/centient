// Co-signer key rotation for a 2-of-3 multisig account (#265, SOW feature 18).
//
// One transaction swaps a co-signer: it adds the new key at weight 1 and sets
// the old key's weight to 0, in two set-options operations whose source is the
// multisig account. Set-options is a high-threshold operation, so the account
// needs two of its current signatures.
//
// The transaction's own source is a separate fee account, not the multisig
// account. Payouts keep using the multisig account's sequence number, so a
// transaction built on it would be invalidated by the next payout while it
// waits for offline signatures. A fee account's sequence only moves when its
// holder uses it, so the prepared envelope stays valid until its time bound.
//
// This module never sees a secret it wasn't handed for one signature, and never
// submits: the script does that, after `signatureReport` says it's enough.
import {
  Keypair,
  Operation,
  StrKey,
  TransactionBuilder,
  type Transaction,
  type xdr,
} from "@stellar/stellar-sdk";

/** How long a prepared rotation stays valid: long enough to collect offline signatures. */
export const DEFAULT_ROTATION_WINDOW_SECONDS = 24 * 60 * 60;
export const ROTATION_FEE_STROOPS = "1000";

export interface CurrentSigners {
  masterWeight: number;
  high: number;
  signers: Array<{ key: string; weight: number }>;
}

export interface RotationPlan {
  account: string;
  oldKey: string;
  newKey: string;
}

/**
 * Reasons this rotation can't be prepared against the account as it is now.
 * Empty when it's safe: the old key is an active weight-1 signer, the new key
 * isn't a signer yet and isn't the account itself, and after the swap the
 * account still needs two signatures.
 */
export function rotationProblems(plan: RotationPlan, current: CurrentSigners): string[] {
  const problems: string[] = [];
  for (const [label, key] of [
    ["account", plan.account],
    ["old key", plan.oldKey],
    ["new key", plan.newKey],
  ] as const) {
    if (!StrKey.isValidEd25519PublicKey(key)) problems.push(`${label} is not a valid G… public key`);
  }
  if (problems.length) return problems;
  if (plan.oldKey === plan.newKey) problems.push("old and new key are the same");
  if (plan.newKey === plan.account || plan.oldKey === plan.account) {
    problems.push("the master key can't be rotated this way; rotate a co-signer");
  }
  const old = current.signers.find((s) => s.key === plan.oldKey);
  if (!old || old.weight === 0) problems.push("the old key is not an active signer of the account");
  else if (old.weight !== 1) problems.push(`the old key has weight ${old.weight}, expected 1`);
  if (current.signers.some((s) => s.key === plan.newKey && s.weight > 0)) {
    problems.push("the new key is already a signer of the account");
  }
  const after = [
    current.masterWeight,
    ...current.signers.filter((s) => s.key !== plan.oldKey && s.key !== plan.newKey).map((s) => s.weight),
    1,
  ];
  if (after.some((w) => w >= current.high)) problems.push("after the swap a single key would reach the high threshold");
  if (after.reduce((a, b) => a + b, 0) < current.high) problems.push("after the swap the account couldn't reach its high threshold");
  return problems;
}

/**
 * The rotation transaction: fee account as source, both set-options operations
 * on the multisig account, valid from now for `windowSeconds`.
 */
export function buildRotationTx(input: {
  feeAccount: ConstructorParameters<typeof TransactionBuilder>[0];
  plan: RotationPlan;
  networkPassphrase: string;
  nowSeconds?: number;
  windowSeconds?: number;
}): Transaction {
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  const window = input.windowSeconds ?? DEFAULT_ROTATION_WINDOW_SECONDS;
  if (input.feeAccount.accountId() === input.plan.account) {
    throw new Error("the fee account must not be the multisig account: payouts would consume its sequence");
  }
  return new TransactionBuilder(input.feeAccount, {
    fee: ROTATION_FEE_STROOPS,
    networkPassphrase: input.networkPassphrase,
    timebounds: { minTime: 0, maxTime: now + window },
  })
    .addOperation(
      Operation.setOptions({
        source: input.plan.account,
        signer: { ed25519PublicKey: input.plan.newKey, weight: 1 },
      }),
    )
    .addOperation(
      Operation.setOptions({
        source: input.plan.account,
        signer: { ed25519PublicKey: input.plan.oldKey, weight: 0 },
      }),
    )
    .build();
}

/** The longest an envelope may stay valid: collected signatures must not stay usable for long. */
export const MAX_ROTATION_WINDOW_SECONDS = 7 * 24 * 60 * 60;
/** The most a rotation may pay in fees, in stroops. */
export const MAX_ROTATION_FEE_STROOPS = 10_000;

/**
 * Reasons an envelope must not be signed or submitted, whoever built it: it has
 * to be exactly the plan's two operations, on the multisig account, paid by a
 * separate fee account, with a bounded expiry and a small fee. `sign` and
 * `submit` both check this, so an envelope edited between signers is refused.
 */
export function envelopeProblems(tx: Transaction, plan: RotationPlan, nowSeconds = Math.floor(Date.now() / 1000)): string[] {
  const problems: string[] = [];
  if (tx.source === plan.account) {
    problems.push("the transaction source is the multisig account: a payout would invalidate it; use a separate fee account");
  }
  const maxTime = Number(tx.timeBounds?.maxTime ?? 0);
  if (!maxTime) problems.push("the envelope has no expiry");
  else if (maxTime > nowSeconds + MAX_ROTATION_WINDOW_SECONDS) problems.push("the envelope stays valid for more than 7 days");
  else if (maxTime <= nowSeconds) problems.push("the envelope has expired");
  if (Number(tx.fee) > MAX_ROTATION_FEE_STROOPS) problems.push(`the fee ${tx.fee} stroops is above ${MAX_ROTATION_FEE_STROOPS}`);
  const ops = tx.operations;
  const isSwap = (i: number, key: string, weight: number) => {
    const op = ops[i];
    return (
      op?.type === "setOptions" &&
      op.source === plan.account &&
      op.signer != null &&
      "ed25519PublicKey" in op.signer &&
      op.signer.ed25519PublicKey === key &&
      Number(op.signer.weight ?? 0) === weight &&
      op.masterWeight == null &&
      op.lowThreshold == null &&
      op.medThreshold == null &&
      op.highThreshold == null &&
      op.setFlags == null &&
      op.clearFlags == null &&
      op.inflationDest == null &&
      op.homeDomain == null
    );
  };
  if (ops.length !== 2 || !isSwap(0, plan.newKey, 1) || !isSwap(1, plan.oldKey, 0)) {
    problems.push("the operations aren't exactly: add the new key at weight 1, then set the old key to 0, on the multisig account");
  }
  return problems;
}

export interface RotationSummary {
  hash: string;
  feeAccount: string;
  sequence: string;
  maxTime: string;
  operations: Array<{ source: string | undefined; signer: string; weight: number }>;
}

/** What a signer checks before signing, decoded from the envelope itself. */
export function summarizeRotationTx(tx: Transaction): RotationSummary {
  return {
    hash: tx.hash().toString("hex"),
    feeAccount: tx.source,
    sequence: tx.sequence,
    maxTime: tx.timeBounds?.maxTime ?? "none",
    operations: tx.operations.map((op) => {
      if (op.type !== "setOptions" || !op.signer || !("ed25519PublicKey" in op.signer)) {
        throw new Error(`unexpected operation ${op.type} in a rotation transaction`);
      }
      return {
        source: op.source,
        signer: String(op.signer.ed25519PublicKey),
        weight: Number(op.signer.weight ?? 0),
      };
    }),
  };
}

/** Add one signature. Refuses a key that would add nothing the rotation needs. */
export function signRotationTx(tx: Transaction, keypair: Keypair, allowed: string[]): void {
  if (!allowed.includes(keypair.publicKey())) {
    throw new Error("this key is neither the fee account nor a current signer of the multisig account");
  }
  if (signersOf(tx, [keypair.publicKey()]).length) throw new Error("this key already signed");
  tx.sign(keypair);
}

/** The public keys whose valid signatures the envelope carries. */
export function signersOf(tx: Transaction, candidates: string[] = [tx.source]): string[] {
  const hash = tx.hash();
  const found: string[] = [];
  for (const sig of tx.signatures as xdr.DecoratedSignature[]) {
    const hint = sig.hint();
    for (const key of candidates) {
      const kp = Keypair.fromPublicKey(key);
      if (!kp.signatureHint().equals(hint)) continue;
      if (kp.verify(hash, sig.signature())) found.push(key);
    }
  }
  return [...new Set(found)];
}

export interface SignatureReport {
  feeSigned: boolean;
  /** Current signers of the multisig account whose signatures are on the envelope. */
  multisigSigners: string[];
  multisigWeight: number;
  high: number;
  ready: boolean;
}

/** Whether the envelope carries the fee account's and enough multisig signatures. */
export function signatureReport(tx: Transaction, plan: RotationPlan, current: CurrentSigners): SignatureReport {
  const weights = new Map<string, number>([[plan.account, current.masterWeight]]);
  for (const s of current.signers) if (s.weight > 0) weights.set(s.key, s.weight);
  const found = signersOf(tx, [tx.source, ...weights.keys()]);
  const multisigSigners = found.filter((k) => weights.has(k));
  const multisigWeight = multisigSigners.reduce((a, k) => a + (weights.get(k) ?? 0), 0);
  const feeSigned = found.includes(tx.source);
  return {
    feeSigned,
    multisigSigners,
    multisigWeight,
    high: current.high,
    ready: feeSigned && multisigWeight >= current.high,
  };
}
