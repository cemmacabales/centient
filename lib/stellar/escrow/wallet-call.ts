// Escrow calls a partner signs in Varial (#251 reclaim, #254 fund).
//
// The server builds and simulates the call with the partner's account as the
// transaction source, hands the XDR to the browser to sign, and submits the
// signed envelope. It submits only what it would have built: one
// `invokeHostFunction` calling this escrow's expected function on the expected
// campaign, from the signed-in partner's account, signed by that account. It
// is never a relay for anything else.
import { Address, Keypair, rpc, scValToNative, TransactionBuilder, type Transaction } from "@stellar/stellar-sdk";
import { networkPassphrase } from "@/lib/stellar/config";
import { createRpcTransport, rpcTimeoutMs, rpcUrl } from "@/lib/stellar/rpc";
import {
  createEscrowClient,
  escrowContractId,
  EscrowError,
  simulationError,
  SUBMIT_TIMEOUT_SECONDS,
  toEscrowError,
} from "./index";

type Env = Readonly<Record<string, string | undefined>>;

export type WalletCall =
  | { method: "reclaim"; campaign: string }
  | { method: "fund"; campaign: string; amount: bigint; trancheCap: bigint };

/** Build and simulate `call` with `account` as source; the unsigned XDR for Varial. */
export async function buildWalletCall(account: string, call: WalletCall, env: Env = process.env): Promise<string> {
  const client = createEscrowClient({ publicKey: account, env });
  const options = { timeoutInSeconds: SUBMIT_TIMEOUT_SECONDS };
  let tx;
  try {
    tx =
      call.method === "reclaim"
        ? await client.reclaim({ campaign: call.campaign }, options)
        : await client.fund(
            { campaign: call.campaign, funder: account, amount: call.amount, tranche_cap: call.trancheCap },
            options,
          );
  } catch (error) {
    throw toEscrowError(call.method, error);
  }
  const simError = simulationError(tx.simulation);
  if (simError) throw toEscrowError(call.method, simError);
  return tx.toXDR();
}

export class WalletCallRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WalletCallRefused";
  }
}

/**
 * Check that a signed envelope is exactly `call` on this escrow, from and
 * signed by `account`. Throws {@link WalletCallRefused} otherwise.
 */
export function checkSignedCall(xdr: string, account: string, call: WalletCall, env: Env = process.env): Transaction {
  let parsed;
  try {
    parsed = TransactionBuilder.fromXDR(xdr, networkPassphrase());
  } catch {
    throw new WalletCallRefused("not a transaction envelope");
  }
  if ("innerTransaction" in parsed) throw new WalletCallRefused("fee-bump envelopes aren't accepted");
  const tx = parsed;
  if (tx.source !== account) throw new WalletCallRefused("the transaction isn't from the signed-in account");
  if (tx.operations.length !== 1 || tx.operations[0].type !== "invokeHostFunction") {
    throw new WalletCallRefused("expected exactly one contract call");
  }
  const fn = tx.operations[0].func;
  if (fn.switch().name !== "hostFunctionTypeInvokeContract") throw new WalletCallRefused("not a contract call");
  const invoke = fn.invokeContract();
  if (Address.fromScAddress(invoke.contractAddress()).toString() !== escrowContractId(env)) {
    throw new WalletCallRefused("not this escrow");
  }
  if (invoke.functionName().toString() !== call.method) throw new WalletCallRefused(`not a ${call.method} call`);
  const args = invoke.args().map((a) => scValToNative(a));
  if (args[0] !== call.campaign) throw new WalletCallRefused("not this campaign");
  if (call.method === "fund") {
    const [, funder, amount, cap] = args;
    if (funder !== account || BigInt(amount) !== call.amount || BigInt(cap) !== call.trancheCap) {
      throw new WalletCallRefused("the fund arguments changed");
    }
  }
  const key = Keypair.fromPublicKey(account);
  const signed = tx.signatures.some((s) => s.hint().equals(key.signatureHint()) && key.verify(tx.hash(), s.signature()));
  if (!signed) throw new WalletCallRefused("not signed by the signed-in account");
  return tx;
}

/**
 * The network accepted the transaction but it wasn't confirmed in time. It may
 * still land: callers must show the hash as pending, never as "nothing moved".
 */
export class WalletCallUnconfirmed extends Error {
  constructor(readonly method: string, readonly hash: string) {
    super(`escrow ${method}: accepted but not confirmed yet (${hash})`);
    this.name = "WalletCallUnconfirmed";
  }
}

export interface SubmittedCall {
  hash: string;
  ledger: number;
  /** The call's return value, decoded (USDC units for reclaim). */
  result: unknown;
}

/** Submit a checked envelope and wait for it: only `SUCCESS` returns. */
export async function submitWalletCall(
  tx: Transaction,
  method: string,
  server: Pick<rpc.Server, "sendTransaction" | "getTransaction"> = createRpcTransport(rpcUrl(), rpcTimeoutMs()),
): Promise<SubmittedCall> {
  // Known before sending: if RPC's answer is lost, the transaction may still
  // land, and the caller must be able to follow it by this hash.
  const hash = tx.hash().toString("hex");
  let sent: Awaited<ReturnType<typeof server.sendTransaction>> | null = null;
  try {
    sent = await server.sendTransaction(tx);
  } catch {
    // Ambiguous: it may have been forwarded. Look for it by hash below.
  }
  if (sent && (sent.status === "ERROR" || sent.status === "TRY_AGAIN_LATER")) {
    throw new EscrowError(method, `the network refused the transaction (${sent.errorResult?.result().switch().name ?? sent.status})`, {
      hash,
    });
  }
  const deadline = Date.now() + SUBMIT_TIMEOUT_SECONDS * 1000;
  while (Date.now() < deadline) {
    const got = await server.getTransaction(hash).catch(() => null);
    if (got?.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      return { hash, ledger: got.ledger, result: got.returnValue ? scValToNative(got.returnValue) : undefined };
    }
    if (got?.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw new EscrowError(method, "the transaction failed on-chain", { hash });
    }
    await new Promise((r) => setTimeout(r, 1_000));
  }
  throw new WalletCallUnconfirmed(method, hash);
}
