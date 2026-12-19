import { NextRequest, NextResponse } from "next/server";
import { loadProofData } from "@/lib/proof";

export const dynamic = "force-dynamic";

/**
 * The public proof page's numbers as JSON (#262): Horizon totals, what the page
 * shows, the exclusion list with each wallet's excluded total, per-wallet rows
 * and live escrow balances. `?payouts=all` adds every listed payout.
 * `scripts/proof-check.ts` compares this with Horizon and the contract.
 */
export async function GET(req: NextRequest) {
  const data = await loadProofData();
  const withPayouts = req.nextUrl.searchParams.get("payouts") === "all";
  const payouts = data.payouts
    ? {
        ...data.payouts,
        payouts: withPayouts
          ? data.payouts.payouts.map((p) => ({ ...p, units: p.units.toString() }))
          : undefined,
      }
    : null;
  return NextResponse.json(
    { ...data, payouts },
    { headers: { "Cache-Control": "public, max-age=30" } },
  );
}
