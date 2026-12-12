// The campaign escrow from the app's side (#247, ADR-0014).
//
// Everything that talks to the Soroban escrow goes through here: the contract
// ID for this environment, the USDC Stellar Asset Contract it must hold, and
// the generated client (`client.generated.ts`, from scripts/escrow/bindings.sh).
// A write is always the same four steps: simulate → sign → send → poll
// `getTransaction`. Reads stop after the simulation.
//
// Who signs is the caller's business. A partner signs `fund` and `reclaim` in
// its wallet (Varial); the payout account's calls (#253) are signed by the ops
// key and the policy co-signer. This module never holds a secret.
import { contract, StrKey } from "@stellar/stellar-sdk";
import { networkPassphrase, usdcAsset } from "@/lib/stellar/config";
import { createRpcTransport, rpcTimeoutMs, rpcUrl } from "@/lib/stellar/rpc";
import { Client, Errors, type Balance, type Campaign, type Config } from "./client.generated";

export type { Balance, Campaign, Config } from "./client.generated";

type Env = Readonly<Record<string, string | undefined>>;

/** How long `send` polls `getTransaction` before giving up on a transaction. */
export const SUBMIT_TIMEOUT_SECONDS = 60;

// --- configuration ------------------------------------------------------------

/**
 * This environment's escrow deployment, from `ESCROW_CONTRACT_ID` (a `C…`
 * contract address). Each environment names its own: a fix ships as a fresh
 * deployment (scripts/escrow/deploy.sh) and the variable moves to it.
 */
export function escrowContractId(env: Env = process.env): string {
  const id = env.ESCROW_CONTRACT_ID?.trim();
  if (!id) {
    throw new EscrowConfigError("ESCROW_CONTRACT_ID is not configured (see docs/escrow-runbook.md)");
  }
  if (!StrKey.isValidContract(id)) {
    throw new EscrowConfigError("ESCROW_CONTRACT_ID must be a contract address (C…)");
  }
  return id;
}

/** Whether this environment has an escrow at all. Pages use it to hide escrow UI. */
export function escrowConfigured(env: Env = process.env): boolean {
  return Boolean(env.ESCROW_CONTRACT_ID?.trim());
}

/**
 * The USDC Stellar Asset Contract: the contract address of the classic USDC
 * asset (`STELLAR_USDC_ISSUER`) on this network. Classic USDC and the SAC are
 * one asset, so a partner's ordinary USDC balance is what `fund` moves.
 */
export function usdcSacId(): string {
  return usdcAsset().contractId(networkPassphrase());
}

export class EscrowConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EscrowConfigError";
  }
}

// --- errors -------------------------------------------------------------------

/** The contract's own error names, by code (`Error(Contract, #n)`). */
export type EscrowErrorName = (typeof Errors)[keyof typeof Errors]["message"];

/**
 * A call the contract refused, or a transaction that didn't land. `contractError`
 * is set when the contract itself said no (for example `CampaignNotFound`).
 */
export class EscrowError extends Error {
  readonly method: string;
  readonly contractError?: EscrowErrorName;
  readonly contractCode?: number;
  readonly hash?: string;

  constructor(
    method: string,
    message: string,
    options: { contractCode?: number; hash?: string; cause?: unknown } = {},
  ) {
    super(`escrow ${method}: ${message}`, { cause: options.cause });
    this.name = "EscrowError";
    this.method = method;
    this.contractCode = options.contractCode;
    this.contractError = options.contractCode !== undefined ? contractErrorName(options.contractCode) : undefined;
    this.hash = options.hash;
  }
}

export function contractErrorName(code: number): EscrowErrorName | undefined {
  return (Errors as Record<number, { message: EscrowErrorName }>)[code]?.message;
}

/** The contract error code in a simulation or result message, if there is one. */
export function contractErrorCode(error: unknown): number | undefined {
  const text = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const match = /Error\(Contract, #(\d+)\)/.exec(text);
  return match ? Number(match[1]) : undefined;
}

export function toEscrowError(method: string, error: unknown, hash?: string): EscrowError {
  if (error instanceof EscrowError) return error;
  const code = contractErrorCode(error);
  if (code !== undefined) {
    return new EscrowError(method, contractErrorName(code) ?? `contract error #${code}`, {
      contractCode: code,
      hash,
      cause: error,
    });
  }
  const name = error instanceof Error ? error.name : "Error";
  return new EscrowError(method, `failed (${name})`, { hash, cause: error });
}

// --- client -------------------------------------------------------------------

/** Signs a transaction envelope. Freighter/Varial's `signTransaction` has this shape. */
export type SignTransaction = NonNullable<contract.ClientOptions["signTransaction"]>;

export interface EscrowClientOptions {
  /** The transaction source, and the signer of `fund`/`reclaim`. Omit for reads. */
  publicKey?: string;
  signTransaction?: SignTransaction;
  env?: Env;
}

/**
 * The generated client, bound to this environment's contract, network and RPC.
 * It shares the RPC module's endpoint and per-request deadline.
 */
export function createEscrowClient(options: EscrowClientOptions = {}): Client {
  const env = options.env ?? process.env;
  const url = rpcUrl(env);
  return new Client({
    contractId: escrowContractId(env),
    networkPassphrase: networkPassphrase(),
    rpcUrl: url,
    allowHttp: url.startsWith("http://"),
    server: createRpcTransport(url, rpcTimeoutMs(env)),
    publicKey: options.publicKey,
    signTransaction: options.signTransaction,
  });
}

/**
 * The error string of a failed simulation, if it failed. A contract refusal
 * reads `HostError: Error(Contract, #n)`.
 */
export function simulationError(simulation: unknown): string | undefined {
  if (typeof simulation !== "object" || simulation === null) return undefined;
  const error = (simulation as { error?: unknown }).error;
  return typeof error === "string" ? error : undefined;
}

/** The parts of an `AssembledTransaction` that {@link submit} uses. */
export interface SubmittableTx<T> {
  readonly simulation?: unknown;
  readonly isReadCall: boolean;
  sign(opts?: { signTransaction?: SignTransaction }): Promise<void>;
  send(): Promise<{
    result: T;
    sendTransactionResponse?: { hash: string };
    getTransactionResponse?: { status: string; ledger?: number };
  }>;
}

export interface Submitted<T> {
  hash: string;
  ledger: number;
  result: T;
}

/**
 * Sign, send and confirm a simulated write. `send` polls `getTransaction`
 * until the transaction succeeds, fails or {@link SUBMIT_TIMEOUT_SECONDS}
 * pass; only `SUCCESS` returns.
 */
export async function submit<T>(method: string, tx: SubmittableTx<T>): Promise<Submitted<T>> {
  const simError = simulationError(tx.simulation);
  if (simError) throw toEscrowError(method, simError);
  if (tx.isReadCall) {
    throw new EscrowError(method, "is a read; there is nothing to submit");
  }
  try {
    await tx.sign();
  } catch (error) {
    throw toEscrowError(method, error);
  }
  let sent: Awaited<ReturnType<SubmittableTx<T>["send"]>>;
  try {
    sent = await tx.send();
  } catch (error) {
    throw toEscrowError(method, error);
  }
  const hash = sent.sendTransactionResponse?.hash;
  const final = sent.getTransactionResponse;
  if (!hash || final?.status !== "SUCCESS" || typeof final.ledger !== "number") {
    throw new EscrowError(method, `transaction did not succeed (${final?.status ?? "no status"})`, { hash });
  }
  return { hash, ledger: final.ledger, result: sent.result };
}

/**
 * Run a simulated read and return its value. A contract refusal surfaces as an
 * {@link EscrowError} with its code: the SDK reports it as a failed simulation
 * (and an `Err` result), never as the value.
 */
export async function read<T>(
  method: string,
  build: () => Promise<{ simulation?: unknown; result: T }>,
): Promise<T> {
  let tx: { simulation?: unknown; result: T };
  try {
    tx = await build();
  } catch (error) {
    throw toEscrowError(method, error);
  }
  const simError = simulationError(tx.simulation);
  if (simError) throw toEscrowError(method, simError);
  let result: T;
  try {
    result = tx.result;
  } catch (error) {
    throw toEscrowError(method, error);
  }
  if (isErrResult(result)) throw new EscrowError(method, "refused by the contract");
  return result;
}

/** The SDK's `Err` result (`contract.Err`), which a read returns instead of throwing. */
function isErrResult(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { isErr?: unknown }).isErr === "function" &&
    (value as { isErr(): boolean }).isErr()
  );
}

// --- reads --------------------------------------------------------------------

export function readEscrowConfig(client: Client = createEscrowClient()): Promise<Config> {
  return read("config", () => client.config());
}

/** `{ escrowed, released }` for a campaign, in USDC units (7 decimals). */
export function readBalance(campaign: string, client: Client = createEscrowClient()): Promise<Balance> {
  return read("balance", () => client.balance({ campaign }));
}

/** A campaign's full on-chain state, or `null` if nobody has funded it. */
export async function readCampaign(
  campaign: string,
  client: Client = createEscrowClient(),
): Promise<Campaign | null> {
  try {
    return await read("campaign", () => client.campaign({ campaign }));
  } catch (error) {
    if (error instanceof EscrowError && error.contractError === "CampaignNotFound") return null;
    throw error;
  }
}

/** #258: the root anchored for an export, as lowercase hex, or `null` if none is. */
export async function readAnchoredRoot(
  campaign: string,
  exportId: string,
  client: Client = createEscrowClient(),
): Promise<string | null> {
  try {
    const root = await read("anchored", () => client.anchored({ campaign, export: exportId }));
    return Buffer.from(root).toString("hex");
  } catch (error) {
    if (error instanceof EscrowError && error.contractError === "NotAnchored") return null;
    throw error;
  }
}

// --- writes -------------------------------------------------------------------

export interface FundInput {
  campaign: string;
  /** The partner wallet: the transaction source and the `fund` signer. */
  funder: string;
  /** USDC units (1 USDC = 10_000_000). */
  amount: bigint;
  /** The largest tranche the payout account may queue, in USDC units. */
  trancheCap: bigint;
  signTransaction: SignTransaction;
  env?: Env;
}

/**
 * Move USDC from the partner's wallet into escrow for a campaign. The partner
 * is the transaction source, so its envelope signature is the `fund`
 * authorization. Returns the transaction hash and the campaign's new balance.
 */
export async function fundCampaign(input: FundInput): Promise<Submitted<Balance>> {
  if (!StrKey.isValidEd25519PublicKey(input.funder)) {
    throw new EscrowError("fund", "funder must be a Stellar account (G…)");
  }
  if (input.amount <= 0n || input.trancheCap <= 0n) {
    throw new EscrowError("fund", "amount and tranche cap must be positive", {
      contractCode: 1,
    });
  }
  const client = createEscrowClient({
    publicKey: input.funder,
    signTransaction: input.signTransaction,
    env: input.env,
  });
  let tx;
  try {
    tx = await client.fund(
      {
        campaign: input.campaign,
        funder: input.funder,
        amount: input.amount,
        tranche_cap: input.trancheCap,
      },
      { timeoutInSeconds: SUBMIT_TIMEOUT_SECONDS },
    );
  } catch (error) {
    throw toEscrowError("fund", error);
  }
  return submit("fund", tx);
}

// --- health -------------------------------------------------------------------

export type EscrowCheck =
  | {
      status: "ok";
      contractId: string;
      token: string;
      admin: string;
      payout: string;
    }
  | {
      status: "unconfigured";
    }
  | {
      status: "error";
      contractId?: string;
      problem: "config" | "unreachable" | "wrong_token" | "wrong_admin";
    };

/**
 * Whether this deployment's escrow is the one it should be: `config()` read
 * through the generated client, its token the USDC SAC, its admin the payout
 * account (`STELLAR_PLATFORM_ACCOUNT`). Never throws.
 */
export async function checkEscrow(
  options: { env?: Env; readConfig?: () => Promise<Config> } = {},
): Promise<EscrowCheck> {
  const env = options.env ?? process.env;
  if (!escrowConfigured(env)) return { status: "unconfigured" };
  let contractId: string;
  let sac: string;
  try {
    contractId = escrowContractId(env);
    sac = usdcSacId();
  } catch {
    return { status: "error", problem: "config" };
  }
  // Without the payout account there is nothing to check the admin against,
  // and an unchecked admin is not healthy.
  const platform = env.STELLAR_PLATFORM_ACCOUNT?.trim();
  if (!platform || !/^G[A-Z2-7]{55}$/.test(platform)) {
    return { status: "error", contractId, problem: "config" };
  }
  let config: Config;
  try {
    config = await (options.readConfig ?? (() => readEscrowConfig(createEscrowClient({ env }))))();
  } catch {
    return { status: "error", contractId, problem: "unreachable" };
  }
  if (config.token !== sac) return { status: "error", contractId, problem: "wrong_token" };
  if (config.admin !== platform) return { status: "error", contractId, problem: "wrong_admin" };
  return { status: "ok", contractId, token: config.token, admin: config.admin, payout: config.payout };
}
