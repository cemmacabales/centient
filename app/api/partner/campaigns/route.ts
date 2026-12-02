import { NextResponse } from "next/server";
import { withPartner } from "@/lib/partner/session";
import { createPartnerCampaign, listPartnerCampaigns, type CreateCampaignInput } from "@/lib/partner/campaigns";
import { escrowConfigured } from "@/lib/stellar/escrow";

export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "no-store" };

/** GET /api/partner/campaigns — the partner's campaigns, amounts read from the escrow (#251). */
export const GET = withPartner(async (_req, _ctx, partner) => {
  if (!escrowConfigured()) return NextResponse.json({ error: "escrow_unconfigured" }, { status: 503, headers: NO_STORE });
  return NextResponse.json({ campaigns: await listPartnerCampaigns(partner.account) }, { headers: NO_STORE });
});

/** POST /api/partner/campaigns — `{ name, budget, trancheCap }` in USDC; funding is #254. */
export const POST = withPartner(async (req, _ctx, partner) => {
  if (!escrowConfigured()) return NextResponse.json({ error: "escrow_unconfigured" }, { status: 503, headers: NO_STORE });
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return NextResponse.json({ error: "invalid_body" }, { status: 400, headers: NO_STORE });
  const result = await createPartnerCampaign(partner.account, body as CreateCampaignInput);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400, headers: NO_STORE });
  return NextResponse.json({ id: result.id }, { status: 201, headers: NO_STORE });
});
