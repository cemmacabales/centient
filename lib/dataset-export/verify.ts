// Verify an export file against the root anchored on-chain (#264). Needs only
// the file, the contract id, the escrow campaign key and the export id, and a
// public Stellar RPC. No Centient credentials, no Centient server.
//
// Imports stay relative or third-party, so `scripts/export-verify.ts` runs on
// its own with `npx tsx`.
import {
  Account,
  BASE_FEE,
  Contract,
  nativeToScVal,
  Networks,
  rpc,
  scValToNative,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import { EmptyExportError, jsonlLines, MalformedExportError, merkleRootHex } from "./merkle";

/** Simulation needs a source; reads don't need it to exist. */
const READ_SOURCE = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

export const PUBLIC_RPC = {
  testnet: "https://soroban-testnet.stellar.org",
  public: "https://mainnet.sorobanrpc.com",
} as const;

export type Network = keyof typeof PUBLIC_RPC;

/** The contract's NotAnchored error (contracts/escrow/src/lib.rs). */
const NOT_ANCHORED = 12;

/** Read `anchored(campaign, export)` through RPC: the root as hex, or null when none is anchored. */
export async function readAnchoredRootRpc(opts: {
  rpcUrl: string;
  network: Network;
  contractId: string;
  campaign: string;
  exportId: string;
}): Promise<string | null> {
  const server = new rpc.Server(opts.rpcUrl, { allowHttp: opts.rpcUrl.startsWith("http://") });
  const tx = new TransactionBuilder(new Account(READ_SOURCE, "0"), {
    fee: BASE_FEE,
    networkPassphrase: opts.network === "public" ? Networks.PUBLIC : Networks.TESTNET,
  })
    .addOperation(
      new Contract(opts.contractId).call(
        "anchored",
        nativeToScVal(opts.campaign, { type: "string" }),
        nativeToScVal(opts.exportId, { type: "string" }),
      ),
    )
    .setTimeout(30)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    if (new RegExp(`Error\\(Contract, #${NOT_ANCHORED}\\)`).test(sim.error)) return null;
    throw new Error(`reading the anchored root failed: ${sim.error}`);
  }
  const retval = sim.result?.retval;
  if (!retval) throw new Error("the read returned no value");
  return Buffer.from(scValToNative(retval) as Uint8Array).toString("hex");
}

export type VerifyOutcome =
  | { status: "match"; rows: number; root: string }
  | { status: "mismatch"; rows: number; root: string; anchored: string }
  | { status: "not_anchored"; rows: number; root: string }
  | { status: "malformed"; reason: string }
  | { status: "empty" };

/** Exit codes: 0 match, 1 mismatch or a malformed file, 2 nothing anchored for this export, 3 the file has no rows. */
export const EXIT_CODE: Record<VerifyOutcome["status"], number> = { match: 0, mismatch: 1, malformed: 1, not_anchored: 2, empty: 3 };

export async function verifyExport(jsonl: string, readRoot: () => Promise<string | null>): Promise<VerifyOutcome> {
  let root: string;
  try {
    root = merkleRootHex(jsonl);
  } catch (error) {
    if (error instanceof EmptyExportError) return { status: "empty" };
    if (error instanceof MalformedExportError) return { status: "malformed", reason: error.message };
    throw error;
  }
  const rows = jsonlLines(jsonl).length;
  const anchored = await readRoot();
  if (anchored === null) return { status: "not_anchored", rows, root };
  return anchored === root ? { status: "match", rows, root } : { status: "mismatch", rows, root, anchored };
}

export function describeOutcome(o: VerifyOutcome): string {
  switch (o.status) {
    case "match":
      return `MATCH: ${o.rows} rows, root ${o.root} equals the root anchored on-chain`;
    case "mismatch":
      return `MISMATCH: ${o.rows} rows, file root ${o.root} differs from the anchored root ${o.anchored}`;
    case "not_anchored":
      return `NOT ANCHORED: ${o.rows} rows, file root ${o.root}; the contract holds no root for this export`;
    case "malformed":
      return `MISMATCH: ${o.reason}, so it can't be the anchored export`;
    case "empty":
      return "EMPTY: the file has no rows, so it has no root to verify";
  }
}
