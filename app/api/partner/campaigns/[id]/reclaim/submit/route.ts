import { NextResponse } from "next/server";
import { withPartner } from "@/lib/partner/session";
import { findOwnCampaign } from "@/lib/partner/campaigns";
import { checkSignedCall, submitWalletCall, WalletCallRefused, WalletCallUnconfirmed } from "@/lib/stellar/escrow/wallet-call";
import { EscrowError } from "@/lib/stellar/escrow";
import { explorerUrl } from "@/lib/stellar/config";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/**
 * POST /api/partner/campaigns/:id/reclaim/submit — `{ xdr }`, the reclaim
 * Varial signed. Submitted only if it is exactly this campaign's reclaim, from
 * and signed by the signed-in partner. Answers the tx hash and what came back.
 */
export const POST = withPartner<Ctx>(async (req, { params }, partner) => {
  const row = await findOwnCampaign(partner.account, (await params).id);
  if (!row) return NextResponse.json({ error: "not_found" }, { status: 404 });
  const body = (await req.json().catch(() => null)) as { xdr?: unknown } | null;
  if (typeof body?.xdr !== "string") return NextResponse.json({ error: "invalid_body" }, { status: 400 });

  const env = { ...process.env, ESCROW_CONTRACT_ID: row.contractId };
  let tx;
  try {
    tx = checkSignedCall(body.xdr, partner.account, { method: "reclaim", campaign: row.id }, env);
  } catch (error) {
    if (error instanceof WalletCallRefused) return NextResponse.json({ error: "refused", reason: error.message }, { status: 400 });
    throw error;
  }
  try {
    const sent = await submitWalletCall(tx, "reclaim");
    return NextResponse.json({
      hash: sent.hash,
      ledger: sent.ledger,
      returned: String(sent.result ?? "0"),
      explorer: `${explorerUrl()}/tx/${sent.hash}`,
    });
  } catch (error) {
    if (error instanceof WalletCallUnconfirmed) {
      return NextResponse.json(
        { hash: error.hash, explorer: `${explorerUrl()}/tx/${error.hash}`, status: "unconfirmed" },
        { status: 202 },
      );
    }
    const hash = error instanceof EscrowError ? error.hash : undefined;
    return NextResponse.json({ error: "failed", hash }, { status: 502 });
  }
});
