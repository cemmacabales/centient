// The policy co-signer's escrow rules (#253 tranche release, #255 refund).
//
// The escrow's admin is the 2-of-3 payout account, so `queue_release` and
// `refund` need the ops key and this co-signer, exactly like a contributor
// payout. The co-signer signs an escrow call only after deciding for itself,
// from Stellar RPC and Centient's own records, that the call is allowed:
//
// - `queue_release`: the campaign is one of Centient's partner campaigns, it's
//   open, nothing is queued, and the tranche is within the funder's cap and
//   the escrowed balance it reads through RPC.
// - `refund`: the campaign still holds something, and the funder the contract
//   will pay is the partner Centient recorded for it.
//
// - `anchor` (#258): the export is one Centient generated for this partner
//   campaign, and the root is the one the co-signer recomputes itself from
//   that export's stored JSONL.
//
// It also adds one rule to contributor payouts: a payout from a campaign that
// escrow funds may not take that campaign's paid total above the tranches the
// contract has released (SOW metric: 0 payouts above released tranches).
import {
  Address,
  nativeToScVal,
  scValToNative,
  TransactionBuilder,
  xdr,
  type FeeBumpTransaction,
  type Transaction,
} from "@stellar/stellar-sdk";
import { networkPassphrase } from "./config";
import { EmptyExportError, MalformedExportError, merkleRootHex } from "@/lib/dataset-export/merkle";
import type { PayoutReference } from "./payout-envelope";

/** The calls the payout account makes on the escrow through the co-signer. */
export type EscrowAdminCall =
  | { method: "queue_release"; campaign: string; amountUnits: bigint }
  | { method: "refund"; campaign: string }
  /** #258: `export` is the dataset_exports id, `root` the 32-byte Merkle root as lowercase hex. */
  | { method: "anchor"; campaign: string; export: string; root: string };

const ROOT_HEX = /^[0-9a-f]{64}$/;

/** The contract arguments for a call, in order. The app builds with these; the co-signer checks against them. */
export function escrowCallArgs(call: EscrowAdminCall): xdr.ScVal[] {
  const campaign = nativeToScVal(call.campaign, { type: "string" });
  if (call.method === "queue_release") return [campaign, nativeToScVal(call.amountUnits, { type: "i128" })];
  if (call.method === "anchor") {
    return [campaign, nativeToScVal(call.export, { type: "string" }), nativeToScVal(Buffer.from(call.root, "hex"), { type: "bytes" })];
  }
  return [campaign];
}

export interface EscrowCoSignRequest {
  stage: "escrow";
  xdr: string;
  call: EscrowAdminCall;
}

/** A campaign as the contract reports it (`campaign()`), in USDC units. */
export interface OnChainCampaign {
  funder: string;
  tranche_cap: bigint;
  funded: bigint;
  released: bigint;
  returned: bigint;
  queued: bigint;
  closed: boolean;
}

/** The escrowed partner campaign a contributor payout draws on, and what it has paid so far. */
export interface EscrowLink {
  /** The escrow's campaign key (the partner campaign id). */
  escrowCampaign: string;
  contractId: string;
  /** Contributor payouts from this campaign that left or may still leave, this one excluded. */
  paidUnits: bigint;
}

/** What the co-signer reads to decide escrow calls: RPC for the contract, its read-only role for Centient's records. */
export interface CoSignerEscrow {
  /** The one escrow this co-signer signs for (ESCROW_CONTRACT_ID), or null when none is configured. */
  contractId: string | null;
  readAdmin(contractId: string): Promise<string>;
  /** Null when the contract has no campaign under this id. */
  readCampaign(contractId: string, campaign: string): Promise<OnChainCampaign | null>;
  /** The partner Centient recorded as this campaign's funder, or null if it isn't a Centient campaign. */
  recordedFunder(contractId: string, campaign: string): Promise<string | null>;
  /** Null when the payout isn't from an escrow-funded campaign. */
  linkForPayout(reference: PayoutReference): Promise<EscrowLink | null>;
  /**
   * #258: the stored JSONL of export `exportId`, or null unless Centient
   * generated it for the Centient campaign that partner campaign `campaign`
   * (in `contractId`) is linked to.
   */
  exportFile(contractId: string, campaign: string, exportId: string): Promise<string | null>;
}

/** A refusal with the HTTP status the co-signer answers it with. 503 means "not now" (RPC unreadable). */
export class EscrowRefusal extends Error {
  constructor(
    message: string,
    readonly status: number = 409,
    readonly code?: string,
  ) {
    super(`escrow co-signer: ${message}`);
    this.name = "EscrowRefusal";
  }
}

export const ABOVE_RELEASED_CODE = "above_released_tranches";

/** Read through RPC, turning a failure into "not now" rather than a signature or a hard refusal. */
async function fromRpc<T>(what: string, read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    throw new EscrowRefusal(`couldn't read ${what} through Stellar RPC (${(error as Error).message})`, 503);
  }
}

export function parseEscrowRequest(parsed: Record<string, unknown>): EscrowCoSignRequest {
  const { xdr: envelope, call } = parsed;
  if (typeof envelope !== "string" || !envelope) throw new Error("request carries no envelope");
  const c = call as Record<string, unknown> | undefined;
  if (!c || typeof c.campaign !== "string" || !c.campaign) throw new Error("request carries no escrow call");
  if (c.method === "refund") return { stage: "escrow", xdr: envelope, call: { method: "refund", campaign: c.campaign } };
  if (c.method === "anchor") {
    if (typeof c.export !== "string" || !c.export) throw new Error("anchor carries no export id");
    if (typeof c.root !== "string" || !ROOT_HEX.test(c.root)) throw new Error("root must be 64 lowercase hex characters");
    return { stage: "escrow", xdr: envelope, call: { method: "anchor", campaign: c.campaign, export: c.export, root: c.root } };
  }
  if (c.method === "queue_release") {
    if (typeof c.amountUnits !== "string") throw new Error("amountUnits must be a decimal string");
    return {
      stage: "escrow",
      xdr: envelope,
      call: { method: "queue_release", campaign: c.campaign, amountUnits: BigInt(c.amountUnits) },
    };
  }
  throw new Error(`unknown escrow call "${String(c.method)}"`);
}

/**
 * The envelope is exactly `call` on `contractId`: one contract call, from
 * `source`, whose only authorizations are the transaction source's own for
 * this same call. Anything else is refused before any read.
 */
export function assertEnvelopeIsCall(
  envelope: string,
  call: EscrowAdminCall,
  contractId: string,
  source: string,
): Transaction {
  let parsed: Transaction | FeeBumpTransaction;
  try {
    parsed = TransactionBuilder.fromXDR(envelope, networkPassphrase());
  } catch {
    throw new EscrowRefusal("not a transaction envelope", 400);
  }
  if ("innerTransaction" in parsed) throw new EscrowRefusal("fee-bump envelopes aren't signed");
  const tx = parsed;
  if (tx.source !== source) throw new EscrowRefusal(`the transaction source ${tx.source} isn't the escrow's admin ${source}`);
  if (tx.operations.length !== 1 || tx.operations[0].type !== "invokeHostFunction") {
    throw new EscrowRefusal("expected exactly one contract call");
  }
  const op = tx.operations[0];
  const fn = op.func;
  if (fn.switch().name !== "hostFunctionTypeInvokeContract") throw new EscrowRefusal("not a contract call");
  const invoke = fn.invokeContract();
  if (Address.fromScAddress(invoke.contractAddress()).toString() !== contractId) {
    throw new EscrowRefusal("not the escrow this co-signer signs for");
  }
  if (invoke.functionName().toString() !== call.method) throw new EscrowRefusal(`not a ${call.method} call`);
  const args = invoke.args().map((a) => scValToNative(a));
  if (args[0] !== call.campaign) throw new EscrowRefusal("not the requested campaign");
  if (call.method === "queue_release") {
    if (args.length !== 2 || BigInt(args[1]) !== call.amountUnits) throw new EscrowRefusal("the tranche amount differs from the request");
  } else if (call.method === "anchor") {
    if (args.length !== 3 || args[1] !== call.export) throw new EscrowRefusal("not the requested export");
    if (!(args[2] instanceof Uint8Array) || Buffer.from(args[2]).toString("hex") !== call.root) {
      throw new EscrowRefusal("the anchored root differs from the request");
    }
  } else if (args.length !== 1) {
    throw new EscrowRefusal("unexpected refund arguments");
  }
  // Our signature authorizes the source account. Make sure that's all it
  // authorizes: every auth entry is the source's own, for this very call.
  for (const entry of op.auth ?? []) {
    if (entry.credentials().switch() !== xdr.SorobanCredentialsType.sorobanCredentialsSourceAccount()) {
      throw new EscrowRefusal("the envelope carries an authorization for another account");
    }
    const root = entry.rootInvocation().function();
    if (root.switch().name !== "sorobanAuthorizedFunctionTypeContractFn") throw new EscrowRefusal("unexpected authorization");
    const authorized = root.contractFn();
    if (
      Address.fromScAddress(authorized.contractAddress()).toString() !== contractId ||
      authorized.functionName().toString() !== call.method
    ) {
      throw new EscrowRefusal("an authorization covers a different call");
    }
  }
  return tx;
}

/**
 * Decide one escrow call. Returns the transaction to sign, or throws
 * {@link EscrowRefusal} with the reason.
 */
export async function decideEscrowCall(request: EscrowCoSignRequest, escrow: CoSignerEscrow): Promise<Transaction> {
  const contractId = escrow.contractId;
  if (!contractId) throw new EscrowRefusal("no escrow is configured here (ESCROW_CONTRACT_ID)", 503);
  const { call } = request;
  const admin = await fromRpc("the escrow's config", () => escrow.readAdmin(contractId));
  const tx = assertEnvelopeIsCall(request.xdr, call, contractId, admin);

  const recorded = await escrow.recordedFunder(contractId, call.campaign);
  if (!recorded) throw new EscrowRefusal(`campaign ${call.campaign} isn't a Centient partner campaign`);

  if (call.method === "anchor") {
    // Sign only a root this co-signer recomputes from an export Centient
    // generated for this campaign. The contract keeps roots write-once.
    const jsonl = await escrow.exportFile(contractId, call.campaign, call.export);
    if (jsonl === null) throw new EscrowRefusal(`export ${call.export} isn't one Centient generated for campaign ${call.campaign}`);
    let root: string;
    try {
      root = merkleRootHex(jsonl);
    } catch (error) {
      if (error instanceof EmptyExportError) throw new EscrowRefusal(`export ${call.export} has no rows to anchor`);
      if (error instanceof MalformedExportError) throw new EscrowRefusal(`export ${call.export} isn't a valid export (${error.message})`);
      throw error;
    }
    if (root !== call.root) throw new EscrowRefusal(`the root ${call.root} isn't export ${call.export}'s root ${root}`);
    return tx;
  }
  const chain = await fromRpc("the campaign", () => escrow.readCampaign(contractId, call.campaign));
  if (!chain) throw new EscrowRefusal(`campaign ${call.campaign} was never funded`);
  if (chain.closed) throw new EscrowRefusal(`campaign ${call.campaign} is closed (refunded or reclaimed)`);
  if (chain.funder !== recorded) {
    throw new EscrowRefusal(`the contract's funder ${chain.funder} isn't the partner Centient recorded (${recorded})`);
  }
  const escrowed = chain.funded - chain.released - chain.returned;

  if (call.method === "refund") {
    if (escrowed <= 0n) throw new EscrowRefusal(`campaign ${call.campaign} holds nothing unreleased; there is nothing to refund`);
    return tx;
  }

  if (call.amountUnits <= 0n) throw new EscrowRefusal("the tranche must be positive");
  if (chain.queued > 0n) throw new EscrowRefusal(`a tranche of ${chain.queued} units is already queued`);
  if (call.amountUnits > chain.tranche_cap) {
    throw new EscrowRefusal(`the tranche of ${call.amountUnits} units is above the funder's cap of ${chain.tranche_cap}`);
  }
  if (call.amountUnits > escrowed) {
    throw new EscrowRefusal(`the tranche of ${call.amountUnits} units is above the ${escrowed} units the campaign holds`);
  }
  return tx;
}

/**
 * The contributor-payout rule: refuse a payout that would take an
 * escrow-funded campaign's paid total above its released tranches.
 * `inflight` is what this co-signer has signed for the campaign and not yet
 * seen land.
 */
export async function assertWithinReleasedTranches(
  reference: PayoutReference,
  amountUnits: bigint,
  inflight: (escrowCampaign: string) => bigint,
  escrow: CoSignerEscrow,
): Promise<EscrowLink | null> {
  const link = await escrow.linkForPayout(reference);
  if (!link) return null;
  const chain = await fromRpc("the campaign's released tranches", () => escrow.readCampaign(link.contractId, link.escrowCampaign));
  const released = chain?.released ?? 0n;
  const pending = inflight(link.escrowCampaign);
  if (link.paidUnits + pending + amountUnits > released) {
    throw new EscrowRefusal(
      `payout of ${amountUnits} units would take campaign ${link.escrowCampaign} to ${link.paidUnits + pending + amountUnits} units paid, above the ${released} units its tranches have released`,
      409,
      ABOVE_RELEASED_CODE,
    );
  }
  return link;
}
