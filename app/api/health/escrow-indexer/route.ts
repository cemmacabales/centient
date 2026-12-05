import { NextResponse } from "next/server";
import { escrowConfigured, escrowContractId } from "@/lib/stellar/escrow";
import { indexerHealth } from "@/lib/stellar/escrow/indexer";
import { createRpcTransport, rpcTimeoutMs, rpcUrl } from "@/lib/stellar/rpc";

export const dynamic = "force-dynamic";

/**
 * Escrow indexer lag (#252), for F20's alert (#263): how many ledgers (and
 * roughly seconds) the index is behind RPC right now, and whether it found a
 * gap. 503 when lagging past ESCROW_INDEX_MAX_LAG_LEDGERS (default 720, ~1 h)
 * or when there's a gap. Public: ledger numbers only.
 */
export async function GET() {
  if (!escrowConfigured()) {
    return NextResponse.json({ status: "unconfigured" }, { headers: { "Cache-Control": "no-store" } });
  }
  try {
    const health = await indexerHealth(escrowContractId(), createRpcTransport(rpcUrl(), rpcTimeoutMs()));
    return NextResponse.json(health, {
      status: health.status === "lagging" || health.status === "gap" ? 503 : 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch {
    return NextResponse.json({ status: "error", problem: "unreachable" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
