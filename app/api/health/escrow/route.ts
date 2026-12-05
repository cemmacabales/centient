import { NextResponse } from "next/server";
import { checkEscrow } from "@/lib/stellar/escrow";

export const dynamic = "force-dynamic";

/**
 * Public escrow health (#247): reads `config()` from this environment's escrow
 * (`ESCROW_CONTRACT_ID`) through the generated client and checks that it holds
 * the USDC SAC and answers to the payout account. 503 when it doesn't; 200
 * with `unconfigured` where no escrow is set. Contract IDs are public.
 */
export async function GET() {
  const check = await checkEscrow();
  return NextResponse.json(check, {
    status: check.status === "error" ? 503 : 200,
    headers: { "Cache-Control": "no-store" },
  });
}
