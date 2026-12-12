// The Admin → Escrow actions from a shell, for operators (#253, #255). Run it
// where the app runs, so it reaches the co-signer on the private network:
//
//   railway ssh --service web -- npm run -s escrow:admin -- queue <partner campaign id> <usdc>
//   railway ssh --service web -- npm run -s escrow:admin -- refund <partner campaign id>
//   railway ssh --service web -- npm run -s escrow:admin -- link <partner campaign id> <centient campaign id>
//   railway ssh --service web -- npm run -s escrow:admin -- upkeep
//   railway ssh --service web -- npm run -s escrow:admin -- anchor <export id>
//
// Same code paths as the admin routes: the ops key signs, the policy co-signer
// decides and signs, the contract has the last word.
import { anchorExport } from "@/lib/dataset-export/anchor";
import { linkCampaign, queueTranche, refundEscrow } from "@/lib/partner/escrow-admin";
import { parseAmount } from "@/lib/partner/funding";
import { escrowContractId } from "@/lib/stellar/escrow";
import { runEscrowUpkeep, upkeepKeypair } from "@/lib/stellar/escrow/upkeep";
import { createRpcTransport, rpcTimeoutMs, rpcUrl } from "@/lib/stellar/rpc";

async function main() {
  const [action, id, value] = process.argv.slice(2).filter((a) => a !== "--");
  let out: unknown;
  if (action === "queue" && id && value) {
    const amount = parseAmount(value);
    if (!amount) throw new Error("amount must be a positive USDC amount");
    out = await queueTranche(id, amount);
  } else if (action === "refund" && id) {
    out = await refundEscrow(id);
  } else if (action === "link" && id && value) {
    out = await linkCampaign(id, value);
  } else if (action === "anchor" && id) {
    out = await anchorExport(id);
  } else if (action === "upkeep") {
    const source = upkeepKeypair();
    if (!source) throw new Error("ESCROW_UPKEEP_SECRET is not set");
    const start = Number(process.env.ESCROW_INDEX_START_LEDGER);
    out = await runEscrowUpkeep({
      contractId: escrowContractId(),
      rpc: createRpcTransport(rpcUrl(), rpcTimeoutMs()),
      source,
      startLedger: Number.isInteger(start) && start > 0 ? start : undefined,
    });
  } else {
    throw new Error("usage: escrow:admin queue <id> <usdc> | refund <id> | link <id> <campaignId> | anchor <exportId> | upkeep");
  }
  console.log(JSON.stringify(out, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2));
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
