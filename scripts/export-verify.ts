// Verify a Centient dataset export against its root anchored on-chain (#264).
//
//   npx tsx scripts/export-verify.ts <export.jsonl> \
//     --contract <escrow contract id> --campaign <escrow campaign key> --export <export id> \
//     [--network testnet|public] [--rpc <url>]
//
// It recomputes the file's Merkle root (docs/dataset-export.md), reads the
// anchored root with the contract's read-only `anchored()` through a public
// Stellar RPC, and prints MATCH or MISMATCH. Exit codes: 0 match, 1 mismatch,
// 2 not anchored, 3 empty file, 64 bad arguments. No Centient credentials.
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { describeOutcome, EXIT_CODE, PUBLIC_RPC, readAnchoredRootRpc, verifyExport, type Network } from "../lib/dataset-export/verify";

const USAGE =
  "usage: export-verify <export.jsonl> --contract <C…> --campaign <campaign key> --export <export id> [--network testnet|public] [--rpc <url>]";

async function main(): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: {
        contract: { type: "string" },
        campaign: { type: "string" },
        export: { type: "string" },
        network: { type: "string", default: "testnet" },
        rpc: { type: "string" },
      },
    });
  } catch (error) {
    console.error(`${(error as Error).message}\n${USAGE}`);
    return 64;
  }
  const { values, positionals } = parsed;
  const file = positionals[0];
  const network = values.network as Network;
  if (!file || !values.contract || !values.campaign || !values.export || !(network in PUBLIC_RPC)) {
    console.error(USAGE);
    return 64;
  }
  const rpcUrl = values.rpc ?? PUBLIC_RPC[network];
  const jsonl = readFileSync(file, "utf8");

  console.log(`file      ${file}`);
  console.log(`contract  ${values.contract} (${network}, ${rpcUrl})`);
  console.log(`campaign  ${values.campaign}`);
  console.log(`export    ${values.export}`);
  const outcome = await verifyExport(jsonl, () =>
    readAnchoredRootRpc({ rpcUrl, network, contractId: values.contract!, campaign: values.campaign!, exportId: values.export! }),
  );
  console.log(describeOutcome(outcome));
  return EXIT_CODE[outcome.status];
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error((error as Error).message);
    process.exit(70);
  },
);
