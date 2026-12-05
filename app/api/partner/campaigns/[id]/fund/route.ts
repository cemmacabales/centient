import { NextRequest, NextResponse } from "next/server";
import { withPartner } from "@/lib/partner/session";
import { findOwnCampaign } from "@/lib/partner/campaigns";
import { checkFunding, fundCredited, parseAmount, refusalFromSimulation } from "@/lib/partner/funding";
import { buildWalletCall } from "@/lib/stellar/escrow/wallet-call";
import { networkPassphrase } from "@/lib/stellar/config";

export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "no-store" };

type Ctx = { params: Promise<{ id: string }> };

/**
 * POST /api/partner/campaigns/:id/fund — `{ amount }` in USDC. Checks the wallet
 * (account, USDC trustline, balance) and the campaign (open, within budget),
 * then answers the simulated, unsigned `fund` for Varial to sign (#254).
 * A refusal is a 409 with its reason; nothing is written.
 */
export const POST = withPartner<Ctx>(async (req, { params }, partner) => {
  const row = await findOwnCampaign(partner.account, (await params).id);
  if (!row) return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
  const body = (await req.json().catch(() => null)) as { amount?: unknown } | null;
  const check = await checkFunding(partner.account, row, parseAmount(body?.amount));
  if (!check.ok) return NextResponse.json({ error: check.reason }, { status: 409, headers: NO_STORE });

  try {
    const xdr = await buildWalletCall(
      partner.account,
      { method: "fund", campaign: row.id, amount: check.amount, trancheCap: row.trancheCapUnits },
      { ...process.env, ESCROW_CONTRACT_ID: row.contractId },
    );
    return NextResponse.json(
      { xdr, networkPassphrase: networkPassphrase(), amount: check.amount.toString(), trancheCap: row.trancheCapUnits.toString() },
      { headers: NO_STORE },
    );
  } catch (error) {
    const reason = refusalFromSimulation(error);
    if (reason) return NextResponse.json({ error: reason }, { status: 409, headers: NO_STORE });
    return NextResponse.json({ error: "rpc_unavailable" }, { status: 503, headers: NO_STORE });
  }
});

/** GET /api/partner/campaigns/:id/fund?tx=<hash> — has the indexer credited this fund yet? */
export const GET = withPartner<Ctx>(async (req: NextRequest, { params }, partner) => {
  const row = await findOwnCampaign(partner.account, (await params).id);
  if (!row) return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
  const tx = req.nextUrl.searchParams.get("tx") ?? "";
  if (!/^[0-9a-f]{64}$/.test(tx)) return NextResponse.json({ error: "invalid_tx" }, { status: 400, headers: NO_STORE });
  const event = await fundCredited(row.contractId, row.id, tx);
  return NextResponse.json(
    event ? { status: "credited", ledger: event.ledger, amount: event.amount?.toString() } : { status: "pending" },
    { headers: NO_STORE },
  );
});
