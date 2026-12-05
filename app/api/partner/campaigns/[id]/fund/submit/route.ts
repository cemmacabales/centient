import { NextResponse } from "next/server";
import { withPartner } from "@/lib/partner/session";
import { findOwnCampaign } from "@/lib/partner/campaigns";
import { fundCredited, indexNow, parseAmount, partnerFundingEnabled } from "@/lib/partner/funding";
import { checkSignedCall, submitWalletCall, WalletCallRefused, WalletCallUnconfirmed } from "@/lib/stellar/escrow/wallet-call";
import { EscrowError } from "@/lib/stellar/escrow";
import { explorerUrl } from "@/lib/stellar/config";

export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "no-store" };

type Ctx = { params: Promise<{ id: string }> };

/**
 * POST /api/partner/campaigns/:id/fund/submit — `{ xdr, amount }`: the `fund`
 * Varial signed. Submitted only if it is exactly this campaign's fund of that
 * amount at the campaign's cap, from and signed by the signed-in partner. Then
 * the indexer runs once, and the answer says whether the fund is already
 * credited or still pending (#254, #252).
 */
export const POST = withPartner<Ctx>(async (req, { params }, partner) => {
  if (!partnerFundingEnabled()) return NextResponse.json({ error: "funding_off" }, { status: 409, headers: NO_STORE });
  const row = await findOwnCampaign(partner.account, (await params).id);
  if (!row) return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
  const body = (await req.json().catch(() => null)) as { xdr?: unknown; amount?: unknown } | null;
  const amount = parseAmount(body?.amount);
  if (typeof body?.xdr !== "string" || !amount) {
    return NextResponse.json({ error: "invalid_body" }, { status: 400, headers: NO_STORE });
  }

  let tx;
  try {
    tx = checkSignedCall(
      body.xdr,
      partner.account,
      { method: "fund", campaign: row.id, amount, trancheCap: row.trancheCapUnits },
      { ...process.env, ESCROW_CONTRACT_ID: row.contractId },
    );
  } catch (error) {
    if (error instanceof WalletCallRefused) {
      return NextResponse.json({ error: "refused", reason: error.message }, { status: 400, headers: NO_STORE });
    }
    throw error;
  }

  let sent;
  try {
    sent = await submitWalletCall(tx, "fund");
  } catch (error) {
    if (error instanceof WalletCallUnconfirmed) {
      // Sent, not yet confirmed: it may still land. The dashboard keeps
      // checking this hash; it must not offer to fund again as if nothing moved.
      await indexNow(row.contractId).catch(() => undefined);
      return NextResponse.json(
        { hash: error.hash, explorer: `${explorerUrl()}/tx/${error.hash}`, status: "unconfirmed" },
        { status: 202, headers: NO_STORE },
      );
    }
    const hash = error instanceof EscrowError ? error.hash : undefined;
    return NextResponse.json({ error: "failed", hash }, { status: 502, headers: NO_STORE });
  }
  // The fund is final; a failing index run or lookup only means we can't say
  // "credited" yet. Never lose the hash over it.
  let credited = null;
  try {
    await indexNow(row.contractId);
    credited = await fundCredited(row.contractId, row.id, sent.hash);
  } catch {
    credited = null;
  }
  return NextResponse.json(
    {
      hash: sent.hash,
      ledger: sent.ledger,
      explorer: `${explorerUrl()}/tx/${sent.hash}`,
      status: credited ? "credited" : "pending",
    },
    { headers: NO_STORE },
  );
});
