// The payout account's escrow calls: queue a tranche (#253) and refund (#255).
//
// The escrow's admin is the 2-of-3 payout account, so these calls need two
// signatures, exactly like a contributor payout: the ops key here, and the
// independent policy co-signer, which signs only after reading the campaign
// through Stellar RPC and checking the funder's cap, the balance and the
// recorded funder itself (lib/stellar/cosigner-escrow). The transaction is
// sourced by the payout account, so it takes the payouts' sequence lock.
import {
  BASE_FEE,
  Contract,
  Keypair,
  nativeToScVal,
  rpc,
  TransactionBuilder,
  type Transaction,
} from "@stellar/stellar-sdk";
import prisma from "@/lib/prisma";
import { networkPassphrase } from "@/lib/stellar/config";
import { decideEscrowCall, type EscrowAdminCall } from "@/lib/stellar/cosigner-escrow";
import { deployedCoSignerEscrow, type EscrowRecordsReader } from "@/lib/stellar/cosigner-escrow-reader";
import { resolvePayoutCoSigner } from "@/lib/stellar/payout-cosigner";
import type { EscrowCoSigner, PayoutCoSigner } from "@/lib/stellar/payout-envelope";
import { parsePayoutSignerConfig, withPayoutSequence, type PayoutSignerConfig } from "@/lib/stellar/payout-submitter";
import { createRpcTransport, rpcTimeoutMs, rpcUrl } from "@/lib/stellar/rpc";
import { escrowContractId, EscrowError, SUBMIT_TIMEOUT_SECONDS, toEscrowError } from "./index";
import { submitWalletCall, type SubmittedCall } from "./wallet-call";

type Env = Readonly<Record<string, string | undefined>>;
type AdminRpc = Pick<rpc.Server, "getAccount" | "simulateTransaction" | "sendTransaction" | "getTransaction">;

export interface AdminCallDeps {
  rpc: AdminRpc;
  coSigner: EscrowCoSigner;
  config: PayoutSignerConfig;
  contractId: string;
}

/**
 * The co-signer for escrow calls: the deployed service, or on testnet the
 * gated in-process signer (same gates as payouts), which runs the very same
 * decision against this app's database.
 */
export function resolveEscrowCoSigner(env: Env = process.env): EscrowCoSigner {
  const signer = resolvePayoutCoSigner(env) as PayoutCoSigner & Partial<EscrowCoSigner>;
  if (signer.signEscrow) return signer as EscrowCoSigner;
  const policy = Keypair.fromSecret(env.STELLAR_POLICY_SIGNER_SECRET!.trim());
  const port = deployedCoSignerEscrow(prisma as unknown as EscrowRecordsReader, env);
  return {
    async signEscrow(request) {
      const tx = await decideEscrowCall(request, port);
      return { publicKey: policy.publicKey(), signature: policy.sign(tx.hash()).toString("base64") };
    },
  };
}

export function resolveAdminCallDeps(env: Env = process.env): AdminCallDeps {
  return {
    rpc: createRpcTransport(rpcUrl(env), rpcTimeoutMs(env)),
    coSigner: resolveEscrowCoSigner(env),
    config: parsePayoutSignerConfig(env),
    contractId: escrowContractId(env),
  };
}

/** Build and simulate `call` with the payout account as source; unsigned. */
export async function buildAdminCall(call: EscrowAdminCall, deps: AdminCallDeps): Promise<Transaction> {
  const account = await deps.rpc.getAccount(deps.config.payoutAccount);
  const args =
    call.method === "queue_release"
      ? [nativeToScVal(call.campaign, { type: "string" }), nativeToScVal(call.amountUnits, { type: "i128" })]
      : [nativeToScVal(call.campaign, { type: "string" })];
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: networkPassphrase() })
    .addOperation(new Contract(deps.contractId).call(call.method, ...args))
    .setTimeout(SUBMIT_TIMEOUT_SECONDS)
    .build();
  const sim = await deps.rpc.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw toEscrowError(call.method, sim.error);
  return rpc.assembleTransaction(tx, sim).build();
}

/**
 * Build, sign with the ops key, get the co-signer's signature, check it, and
 * submit. A refusal anywhere stops before anything is sent.
 */
export async function runAdminCall(call: EscrowAdminCall, deps: AdminCallDeps = resolveAdminCallDeps()): Promise<SubmittedCall> {
  return withPayoutSequence(async () => {
    const tx = await buildAdminCall(call, deps);
    tx.sign(deps.config.platformSigner);
    const co = await deps.coSigner.signEscrow({ stage: "escrow", xdr: tx.toXDR(), call });
    if (co.publicKey !== deps.config.coSignerPublicKey) {
      throw new EscrowError(call.method, `the co-signer answered with ${co.publicKey}, not the configured policy key`);
    }
    if (!Keypair.fromPublicKey(co.publicKey).verify(tx.hash(), Buffer.from(co.signature, "base64"))) {
      throw new EscrowError(call.method, "the co-signer's signature doesn't verify against this transaction");
    }
    tx.addSignature(co.publicKey, co.signature);
    return submitWalletCall(tx, call.method, deps.rpc);
  });
}
