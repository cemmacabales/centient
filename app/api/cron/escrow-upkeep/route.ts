import { NextRequest, NextResponse } from "next/server";
import { authenticateCron } from "@/lib/cron-auth";
import { escrowConfigured, escrowContractId } from "@/lib/stellar/escrow";
import { runEscrowUpkeep, upkeepKeypair } from "@/lib/stellar/escrow/upkeep";
import { createRpcTransport, rpcTimeoutMs, rpcUrl } from "@/lib/stellar/rpc";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * #263: the escrow's scheduled upkeep. Executes tranches whose 24 h delay has
 * passed, extends TTLs running low, and alerts when the indexer lags.
 */
export async function POST(req: NextRequest) {
  const authErr = authenticateCron(req);
  if (authErr) return authErr;
  if (!escrowConfigured()) return NextResponse.json({ status: "unconfigured" });
  const source = upkeepKeypair();
  if (!source) return NextResponse.json({ status: "unconfigured", error: "ESCROW_UPKEEP_SECRET is not set" }, { status: 503 });

  const start = Number(process.env.ESCROW_INDEX_START_LEDGER);
  const report = await runEscrowUpkeep({
    contractId: escrowContractId(),
    rpc: createRpcTransport(rpcUrl(), rpcTimeoutMs()),
    source,
    startLedger: Number.isInteger(start) && start > 0 ? start : undefined,
  });
  const failed = report.releases.some((r) => r.status === "failed") || "error" in report.ttl;
  return NextResponse.json({ status: failed ? "partial" : "ok", ...report }, { status: failed ? 500 : 200 });
}
