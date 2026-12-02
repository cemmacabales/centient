import { NextResponse } from "next/server";
import { withPartner } from "@/lib/partner/session";
import { findOwnCampaign } from "@/lib/partner/campaigns";
import { buildWalletCall } from "@/lib/stellar/escrow/wallet-call";
import { EscrowError } from "@/lib/stellar/escrow";
import { networkPassphrase } from "@/lib/stellar/config";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/**
 * POST /api/partner/campaigns/:id/reclaim — the unsigned `reclaim` for Varial
 * to sign (#251). The partner is the source, so its signature is the only
 * authorization: no Centient key is involved. Refused by the contract (not
 * funded, already closed) is a 409 naming why.
 */
export const POST = withPartner<Ctx>(async (_req, { params }, partner) => {
  const row = await findOwnCampaign(partner.account, (await params).id);
  if (!row) return NextResponse.json({ error: "not_found" }, { status: 404 });
  try {
    const xdr = await buildWalletCall(partner.account, { method: "reclaim", campaign: row.id }, {
      ...process.env,
      ESCROW_CONTRACT_ID: row.contractId,
    });
    return NextResponse.json({ xdr, networkPassphrase: networkPassphrase() }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof EscrowError && error.contractError) {
      return NextResponse.json({ error: error.contractError }, { status: 409 });
    }
    return NextResponse.json({ error: "rpc_unavailable" }, { status: 503 });
  }
});
