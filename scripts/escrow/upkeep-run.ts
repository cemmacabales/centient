// Run the escrow upkeep (#263) once against testnet, from this machine.
//
//   ESCROW_UPKEEP_SECRET=S… ESCROW_CONTRACT_ID=C… STELLAR_NETWORK=testnet \
//     DATABASE_URL=<a database whose index is current> npm run escrow:upkeep -- [--force] [--from <ledger>]
//
// Indexes first (so the campaign list is current), executes due tranches, then
// reads every entry's TTL and extends the ones under 20 days; --force extends
// them all, to prove the path. Prints each entry's TTL and every tx hash.
import { escrowContractId } from "@/lib/stellar/escrow";
import { indexEscrowEvents } from "@/lib/stellar/escrow/indexer";
import { alertOnIndexerLag, executeDueReleases, extendEscrowTtls, LEDGERS_PER_DAY, upkeepKeypair } from "@/lib/stellar/escrow/upkeep";
import { createRpcTransport, rpcUrl } from "@/lib/stellar/rpc";

const EXPLORER = "https://stellar.expert/explorer/testnet/tx";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const source = upkeepKeypair();
  if (!source) throw new Error("set ESCROW_UPKEEP_SECRET");
  const contractId = escrowContractId();
  const server = createRpcTransport(rpcUrl(), 30_000);
  const from = Number(arg("from") ?? process.env.ESCROW_INDEX_START_LEDGER);
  console.log(`# Escrow upkeep, ${new Date().toISOString()}\n\nescrow ${contractId}, upkeep key ${source.publicKey()}\n`);

  const index = await indexEscrowEvents({ contractId, rpc: server, startLedger: Number.isInteger(from) && from > 0 ? from : undefined });
  console.log(`index: ${index.status}, ${index.recorded} new events, lag ${index.lagLedgers} ledgers\n`);

  console.log("## Due tranches");
  const releases = await executeDueReleases({ contractId, rpc: server, source });
  if (releases.length === 0) console.log("none queued");
  for (const r of releases) console.log(`- ${r.campaign}: ${r.status}${r.amount ? `, ${r.amount} units` : ""}${r.dueAt ? `, due ${r.dueAt}` : ""}${r.hash ? `, ${EXPLORER}/${r.hash}` : ""}${r.error ? ` (${r.error})` : ""}`);

  console.log("\n## TTL");
  const ttl = await extendEscrowTtls({ contractId, rpc: server, source, force: process.argv.includes("--force") });
  for (const e of ttl.checked) {
    console.log(`- ${e.label}: ${e.left === null ? "not on chain" : `${(e.left / LEDGERS_PER_DAY).toFixed(1)} days left (live until ${e.liveUntil})`}`);
  }
  console.log(`restored: ${ttl.restored.length ? ttl.restored.join(", ") : "none"}`);
  console.log(`extended: ${ttl.extended.length ? ttl.extended.join(", ") : "none"}`);
  for (const h of ttl.txs) console.log(`tx ${EXPLORER}/${h}`);

  if (ttl.txs.length) {
    console.log("\n## TTL after");
    const after = await extendEscrowTtls({ contractId, rpc: server, source, minDays: 0 });
    for (const e of after.checked) console.log(`- ${e.label}: ${e.left === null ? "not on chain" : `${(e.left / LEDGERS_PER_DAY).toFixed(1)} days left`}`);
  }

  console.log("\n## Indexer lag");
  const lag = await alertOnIndexerLag(contractId, server);
  console.log(`${lag.status}, ${lag.lagLedgers ?? "?"} ledgers behind, alert ${lag.alerted ? "sent" : "not needed"}`);
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
