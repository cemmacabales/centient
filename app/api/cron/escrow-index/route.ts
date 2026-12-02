import { NextRequest, NextResponse } from "next/server";
import { authenticateCron } from "@/lib/cron-auth";
import { escrowConfigured, escrowContractId } from "@/lib/stellar/escrow";
import { indexEscrowEvents } from "@/lib/stellar/escrow/indexer";
import { createRpcTransport, rpcTimeoutMs, rpcUrl } from "@/lib/stellar/rpc";

export const dynamic = "force-dynamic";

/**
 * #252: index the escrow's new events from Stellar RPC, each exactly once.
 * Safe to call any time and concurrently: an event already recorded credits
 * nothing. The first run starts at ESCROW_INDEX_START_LEDGER (the escrow's
 * deploy ledger), else at RPC's latest ledger.
 */
export async function POST(req: NextRequest) {
  const authErr = authenticateCron(req);
  if (authErr) return authErr;
  if (!escrowConfigured()) return NextResponse.json({ status: "unconfigured" });

  const start = Number(process.env.ESCROW_INDEX_START_LEDGER);
  const report = await indexEscrowEvents({
    contractId: escrowContractId(),
    rpc: createRpcTransport(rpcUrl(), rpcTimeoutMs()),
    startLedger: Number.isInteger(start) && start > 0 ? start : undefined,
  });
  return NextResponse.json(report, { status: report.status === "ok" ? 200 : 503 });
}
