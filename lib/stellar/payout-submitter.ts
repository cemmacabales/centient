// Sequence-safe submission of multisig payouts (issue #7).
//
// This is the network-facing half of the payout service. It replaces the
// single-key broadcast in `client.payUsdc` for contributor payouts: every payout
// leaves here as a fee-bumped envelope carrying two independent signatures, ours
// and the co-signing policy service's (issue #8).
//
// Sequence safety. The multisig payout account has exactly one sequence number,
// so account-load and submit must not interleave across concurrent payouts. The
// whole build → sign → co-sign → submit cycle runs inside one mutex, which is
// this module's single owner of that critical section — the same ownership rule
// `payUsdc` documents for its own `seqMutex`, moved up to the layer that now
// spans two co-signer round trips. Holding the lock across those round trips is
// deliberate: a slow co-signer serializes payouts, which is correct, where a
// released lock would hand two payouts the same sequence number.
import {
  BASE_FEE,
  Keypair,
  type Asset,
  type FeeBumpTransaction,
  type Transaction,
} from "@stellar/stellar-sdk";
import { Mutex } from "async-mutex";
import { StellarPaymentError, getTxStatus, latestLedgerCloseMs, resultCodes } from "./client";
import { server, usdcAsset } from "./config";
import { buildMultisigFeeBump } from "./multisig-payout";
import { assertPayoutAmountUnits, assertPayoutDestination } from "./payout-amount";
import { assertCustodyBelowThreshold } from "./key-custody";
import type { PayoutReference } from "./payout-envelope";
import {
  applyCoSignature,
  assertPayoutFullySigned,
  buildPayoutPayment,
  signAsPlatform,
  type PayoutCoSigner,
} from "./payout-envelope";

export type PayoutEnvironment = Readonly<Record<string, string | undefined>>;

/** The payout account and the two independent identities that must both sign. */
export interface PayoutSignerConfig {
  payoutAccount: string;
  /** Our own signing key — signature #1, held in this process. */
  platformSigner: Keypair;
  /** The co-signing service's key — signature #2. We hold only the public half. */
  coSignerPublicKey: string;
}

/** How long to wait between Horizon lookups while an outcome is unknown. */
const DEFAULT_AMBIGUOUS_POLL_INTERVAL_MS = 2_000;

/**
 * How long past an envelope's expiry to keep asking Horizon before giving up and
 * handing the payout to a human.
 *
 * This bounds *waiting*, never safety. Only Horizon can license a rebuild; this
 * deadline exists so an unreachable Horizon ends in manual reconciliation
 * instead of polling forever inside the payout mutex.
 */
const DEFAULT_AMBIGUOUS_RESOLVE_GRACE_MS = 60_000;

/** Resolve after `ms`, used to space out Horizon lookups while an outcome is unknown. */
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** One payout to settle, in exact integer units. */
export interface PayoutRequest {
  reference: PayoutReference;
  destination: string;
  amountUnits: bigint;
}

/**
 * Where a payout's signed envelopes are recorded (#38). Kept as an interface so
 * this module stays free of the database: the caller supplies the store.
 *
 * `open` runs after the envelope is fully signed and **before** it is submitted.
 * If it throws, nothing is submitted. `void` runs once an envelope provably
 * cannot apply: a definite rejection, an inclusion that failed, or an absence
 * proven past its time bounds. An envelope whose fate is unknown is left open,
 * for the next payer to settle by its hash rather than by building another.
 * Confirming an envelope that applied is the caller's, in the same write that
 * records the payment.
 */
export interface PayoutAttemptJournal {
  open(envelope: { hash: string; expiresAt: Date }): Promise<void>;
  void(hash: string, outcome: string): Promise<void>;
}

/** Void an attempt without letting a bookkeeping failure replace the payout's own error. */
async function voidQuietly(journal: PayoutAttemptJournal | undefined, hash: string, outcome: string) {
  if (!journal) return;
  await journal.void(hash, outcome).catch((err) => {
    // Left open, the attempt is settled later by its hash, which is safe; it only
    // delays the next envelope for this payout.
    console.error(`[payout-submitter] could not void attempt ${hash} (${outcome}):`, err);
  });
}

/** Horizon's result codes as one short label, for an attempt's recorded outcome. */
function describeResultCodes(err: unknown): string {
  const codes = resultCodes(err);
  // A fee bump's own code is only `tx_fee_bump_inner_failed`; the reason is the inner one.
  return (
    [codes.transaction, codes.inner_transaction, ...(codes.operations ?? [])].filter(Boolean).join(", ") ||
    "unknown"
  );
}

/**
 * Was this envelope rejected for a stale sequence number?
 *
 * Every payout is a fee bump, and Horizon never answers a fee bump with a bare
 * `tx_bad_seq`: it reports `tx_fee_bump_inner_failed` and puts the inner
 * transaction's `tx_bad_seq` in `inner_transaction` (captured on testnet,
 * 2026-09-14; see `client.submitSponsoredTrustline`). Reading only the outer
 * code meant a sequence collision never took the rebuild below and instead spent
 * one of the worker's retries (#46). The bare form is still accepted, since it
 * is what an unwrapped transaction would get.
 */
function isStaleSequence(err: unknown): boolean {
  const codes = resultCodes(err);
  return (
    codes.transaction === "tx_bad_seq" ||
    (codes.transaction === "tx_fee_bump_inner_failed" && codes.inner_transaction === "tx_bad_seq")
  );
}

/**
 * Did Horizon give a definite verdict? A rejection carrying result codes means the
 * transaction was evaluated and never applied, so rebuilding is safe. Anything
 * without them — a timeout, a dropped socket, a 5xx after acceptance — leaves the
 * outcome genuinely unknown.
 */
function isDefiniteRejection(err: unknown): boolean {
  const codes = resultCodes(err);
  return Boolean(codes.transaction || codes.operations?.length);
}

/**
 * Unix milliseconds after which `feeBump` can never be included in a ledger. A
 * fee bump inherits the inner transaction's time bounds, and this deadline is
 * what makes a retry provably safe rather than merely probably safe.
 */
function envelopeExpiryMs(feeBump: FeeBumpTransaction): number | null {
  const maxTime = feeBump.innerTransaction.timeBounds?.maxTime;
  if (!maxTime || maxTime === "0") return null;
  return Number(maxTime) * 1000;
}

/**
 * Settle an unknown submit outcome by identity rather than by guessing.
 *
 * The envelope hash is known before submission, so an ambiguous failure never has
 * to be resolved by rebuilding — we ask Horizon what happened to that exact
 * transaction. Polling continues until the transaction is found, or until it is
 * reported absent by a lookup made after the network's own clock moved past its
 * time bounds, so it can no longer have been included by anyone. Only then is a
 * rebuild safe, and only then is the failure reported as retryable.
 *
 * Everything short of that proof resolves non-retryably, for manual
 * reconciliation rather than a second settlement: an envelope with no time
 * bounds can never be proven dead, and neither can one whose fate Horizon would
 * not tell us before the resolve deadline.
 */
async function resolveAmbiguousSubmit(
  envelopeHash: string,
  feeBump: FeeBumpTransaction,
  request: PayoutRequest,
  pollIntervalMs: number,
  resolveGraceMs: number,
  journal?: PayoutAttemptJournal,
): Promise<{ hash: string }> {
  const expiresAt = envelopeExpiryMs(feeBump);
  const who = `${request.reference.kind} ${request.reference.id}`;
  // Close time of a ledger observed past `expiresAt`, once we have seen one.
  // Recorded rather than acted on immediately: see the ordering note below.
  let expiredLedgerCloseMs: number | null = null;

  for (;;) {
    // A lookup that throws proves nothing — an unreachable Horizon is not
    // evidence the transaction is absent. Swallowing it here is the point: were
    // the raw error allowed to escape, the worker would requeue and rebuild the
    // very payout this function exists to keep from settling twice.
    const status = await getTxStatus(envelopeHash).catch(() => "unknown" as const);
    if (status === "confirmed") return { hash: envelopeHash };
    if (status === "failed") {
      await voidQuietly(journal, envelopeHash, "included and failed");
      throw new StellarPaymentError(
        `submitMultisigPayout: ${who} — transaction ${envelopeHash} was included and failed`,
        "tx_failed",
        false,
      );
    }
    if (expiresAt === null) {
      throw new StellarPaymentError(
        `submitMultisigPayout: ${who} — submit outcome unknown for ${envelopeHash} and the envelope has no time bounds; reconcile manually before reissuing`,
        "ambiguous_submit",
        false,
      );
    }

    // Retry is licensed by exactly one thing: Horizon reporting the transaction
    // absent in a lookup made *after* a ledger closed strictly past the
    // envelope's maxTime. Strictly, because an envelope is still valid at a
    // close time equal to it.
    //
    // The ordering carries the whole proof, so the two observations are never
    // read out of order. An absence seen before that ledger proves nothing: the
    // transaction may have been included in the gap between the two reads, still
    // inside its bounds. So a post-expiry ledger is only *recorded* here, and the
    // next pass's lookup — which necessarily runs after it — is what settles the
    // question. By then Horizon has ingested every ledger up to that one, so a
    // transaction included before maxTime would be visible; if it is still
    // absent, it was never included and never can be.
    if (status === "not_found") {
      if (expiredLedgerCloseMs !== null) {
        await voidQuietly(journal, envelopeHash, "expired unincluded");
        throw new StellarPaymentError(
          `submitMultisigPayout: ${who} — ${envelopeHash} was still absent after ledger close ${new Date(expiredLedgerCloseMs).toISOString()}, past its time bounds; safe to rebuild`,
          "ambiguous_submit",
          true,
        );
      }
      const ledgerCloseMs = await latestLedgerCloseMs();
      if (ledgerCloseMs !== null && ledgerCloseMs > expiresAt) {
        expiredLedgerCloseMs = ledgerCloseMs;
      }
    }

    // Wall clock bounds only how long we wait, never whether a rebuild is safe,
    // so a skewed host clock can end this early but can never make it unsound.
    if (Date.now() > expiresAt + resolveGraceMs) {
      throw new StellarPaymentError(
        `submitMultisigPayout: ${who} — could not establish the fate of ${envelopeHash} before the resolve deadline; reconcile manually before reissuing`,
        "ambiguous_submit",
        false,
      );
    }
    await delay(pollIntervalMs);
  }
}

/** Read one required environment value without applying an unsafe default. */
function requireEnv(env: PayoutEnvironment, name: string): string {
  const value = env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

/**
 * Read the payout signing identities. The co-signer's key must differ from our
 * own: two signatures from one party is not a 2-of-3, and a misconfiguration
 * that pointed both at the same key would silently restore single-key control.
 */
export function parsePayoutSignerConfig(
  env: PayoutEnvironment = process.env,
): PayoutSignerConfig {
  // Custody first: an environment holding two of the three seeds can assemble a
  // valid 2-of-2 by itself, so refuse before building anything that could be
  // signed that way (F-01). The independence check below covers the co-signer
  // being pointed at our own key; this covers us simply holding its key too.
  assertCustodyBelowThreshold(env);
  const payoutAccount = requireEnv(env, "STELLAR_PLATFORM_ACCOUNT").trim();
  assertPayoutDestination(payoutAccount, "STELLAR_PLATFORM_ACCOUNT");
  const platformSigner = Keypair.fromSecret(
    requireEnv(env, "STELLAR_OPS_SIGNER_SECRET").trim(),
  );
  const coSignerPublicKey = requireEnv(env, "STELLAR_POLICY_SIGNER_PUBLIC").trim();
  assertPayoutDestination(coSignerPublicKey, "STELLAR_POLICY_SIGNER_PUBLIC");

  if (coSignerPublicKey === platformSigner.publicKey()) {
    throw new Error(
      "STELLAR_POLICY_SIGNER_PUBLIC must be independent of STELLAR_OPS_SIGNER_SECRET — two signatures from one key is not a 2-of-3",
    );
  }
  return { payoutAccount, platformSigner, coSignerPublicKey };
}

/**
 * Build, dual-sign, and submit one payout against the account's current
 * sequence. Called only from inside the mutex, and re-entered whole on a stale
 * sequence: a rebuilt envelope has a new hash, so both stages are co-signed
 * again rather than carrying signatures over.
 */
async function buildCoSignSubmit(
  request: PayoutRequest,
  config: PayoutSignerConfig,
  asset: Asset,
  coSigner: PayoutCoSigner,
  timeoutSeconds: number | undefined,
  pollIntervalMs: number,
  resolveGraceMs: number,
  journal?: PayoutAttemptJournal,
): Promise<{ hash: string }> {
  const srv = server();
  const account = await srv.loadAccount(config.payoutAccount);
  const fee = await srv.fetchBaseFee().catch(() => Number(BASE_FEE));
  const requiredSigners = [
    config.platformSigner.publicKey(),
    config.coSignerPublicKey,
  ] as const;

  const payment: Transaction = buildPayoutPayment({
    sourceAccount: account,
    destination: request.destination,
    asset,
    amountUnits: request.amountUnits,
    fee: String(fee),
    ...(timeoutSeconds === undefined ? {} : { timeoutSeconds }),
  });
  signAsPlatform(payment, config.platformSigner);
  applyCoSignature(
    payment,
    await coSigner.signPayout({
      stage: "payment",
      xdr: payment.toXDR(),
      destination: request.destination,
      amountUnits: request.amountUnits,
      reference: request.reference,
    }),
    config.coSignerPublicKey,
  );
  assertPayoutFullySigned(payment, requiredSigners);

  // Centient pays the XLM fee from the payout account, so the recipient can hold
  // and spend zero XLM — the property issue #6 proved on testnet.
  const feeBump = buildMultisigFeeBump({
    feeSource: config.payoutAccount,
    baseFee: String(fee),
    innerTransaction: payment,
    requiredSignerPublicKeys: requiredSigners,
  });
  signAsPlatform(feeBump, config.platformSigner);
  applyCoSignature(
    feeBump,
    await coSigner.signPayout({
      stage: "fee_bump",
      xdr: feeBump.toXDR(),
      destination: request.destination,
      amountUnits: request.amountUnits,
      reference: request.reference,
    }),
    config.coSignerPublicKey,
  );
  assertPayoutFullySigned(feeBump, requiredSigners);

  // Known before submission, which is what makes an unknown outcome recoverable:
  // the transaction can be identified afterwards without rebuilding it.
  const envelopeHash = feeBump.hash().toString("hex");

  // #38: recorded before it can land, so a process that dies after Horizon
  // accepts it — but before the caller stores the hash — leaves the next payer
  // an envelope to look up instead of a payout to build again. An envelope with
  // no time bounds could never be proven dead, so it is never journalled.
  if (journal) {
    const expiresAt = envelopeExpiryMs(feeBump);
    if (expiresAt === null) {
      throw new StellarPaymentError(
        `submitMultisigPayout: ${request.reference.kind} ${request.reference.id} — refusing to submit an envelope with no time bounds`,
        "unbounded_envelope",
        false,
      );
    }
    await journal.open({ hash: envelopeHash, expiresAt: new Date(expiresAt) });
  }

  try {
    const res = await srv.submitTransaction(feeBump);
    return { hash: res.hash };
  } catch (err) {
    if (isDefiniteRejection(err)) {
      await voidQuietly(journal, envelopeHash, `rejected: ${describeResultCodes(err)}`);
      throw err;
    }
    return resolveAmbiguousSubmit(
      envelopeHash,
      feeBump,
      request,
      pollIntervalMs,
      resolveGraceMs,
      journal,
    );
  }
}

/**
 * The single owner of account-load + submit for the payout account.
 *
 * Process-local. It serializes concurrent payouts inside one Node process and
 * nothing beyond it, so the deployment must run exactly one payout submitter — a
 * second web instance, a standalone worker alongside the in-process one, or the
 * retry cron running concurrently with the worker can all draw the same sequence.
 * That collision costs throughput rather than correctness (the loser gets
 * tx_bad_seq, rebuilds once, then fails retryably and requeues), but scaling this
 * path horizontally needs a distributed lock spanning the whole cycle below, not
 * just the submit. Inherited from payUsdc's seqMutex; see the payout service
 * runbook.
 */
const payoutSeqMutex = new Mutex();

/**
 * Run `work` holding the payout account's sequence lock. The escrow admin
 * calls (#253 queue_release, #255 refund) are sourced by the payout account
 * too, so they take the same lock as payouts rather than race them for a
 * sequence number.
 */
export function withPayoutSequence<T>(work: () => Promise<T>): Promise<T> {
  return payoutSeqMutex.runExclusive(work);
}

/**
 * Settle one payout as a two-signature, fee-bumped USDC payment. Returns the
 * submitted transaction hash.
 *
 * Failure modes match the rail's existing contract so callers need no new
 * branches: `op_no_trust` (recipient holds no USDC trustline) and
 * `op_no_destination` (recipient unfunded) are permanent and must be marked
 * failed, never retried. A stale sequence is rebuilt and resubmitted once here;
 * sustained contention surfaces as a *retryable* error so the worker requeues
 * with its own backoff rather than spinning inside the lock.
 *
 * A co-signer that refuses, or answers with the wrong key or a signature that
 * does not verify, aborts before submission — there is no path from here to a
 * single-signature payout.
 */
export async function submitMultisigPayout(
  request: PayoutRequest,
  {
    coSigner,
    config,
    asset,
    timeoutSeconds,
    ambiguousPollIntervalMs = DEFAULT_AMBIGUOUS_POLL_INTERVAL_MS,
    ambiguousResolveGraceMs = DEFAULT_AMBIGUOUS_RESOLVE_GRACE_MS,
    attempts,
  }: {
    coSigner: PayoutCoSigner;
    config?: PayoutSignerConfig;
    asset?: Asset;
    timeoutSeconds?: number;
    ambiguousPollIntervalMs?: number;
    ambiguousResolveGraceMs?: number;
    /** Records each signed envelope before submit (#38). */
    attempts?: PayoutAttemptJournal;
  },
): Promise<{ hash: string }> {
  // Validate before taking the lock or touching Horizon: an unpayable request
  // should never occupy the payout account's critical section.
  assertPayoutDestination(request.destination);
  assertPayoutAmountUnits(request.amountUnits);
  const resolved = config ?? parsePayoutSignerConfig();
  const payAsset = asset ?? usdcAsset();

  return payoutSeqMutex.runExclusive(async () => {
    try {
      return await buildCoSignSubmit(
        request,
        resolved,
        payAsset,
        coSigner,
        timeoutSeconds,
        ambiguousPollIntervalMs,
        ambiguousResolveGraceMs,
        attempts,
      );
    } catch (err) {
      const codes = resultCodes(err);

      if (codes.operations?.includes("op_no_destination")) {
        throw new StellarPaymentError(
          `submitMultisigPayout: destination ${request.destination} does not exist or is unfunded (op_no_destination)`,
          "op_no_destination",
          false,
        );
      }
      if (codes.operations?.includes("op_no_trust")) {
        throw new StellarPaymentError(
          `submitMultisigPayout: destination ${request.destination} has no USDC trustline (op_no_trust)`,
          "op_no_trust",
          false,
        );
      }

      if (isStaleSequence(err)) {
        try {
          return await buildCoSignSubmit(
            request,
            resolved,
            payAsset,
            coSigner,
            timeoutSeconds,
            ambiguousPollIntervalMs,
            ambiguousResolveGraceMs,
            attempts,
          );
        } catch (retryErr) {
          if (isStaleSequence(retryErr)) {
            throw new StellarPaymentError(
              `submitMultisigPayout: ${request.reference.kind} ${request.reference.id} — sustained sequence contention (tx_bad_seq after one rebuild); requeue`,
              "tx_bad_seq",
              true,
            );
          }
          throw retryErr;
        }
      }

      throw err;
    }
  });
}
