import { NextResponse } from "next/server";
import { withPartner } from "@/lib/partner/session";
import { findOwnCampaign, viewCampaign } from "@/lib/partner/campaigns";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/partner/campaigns/:id — one of the partner's campaigns, read from the escrow. */
export const GET = withPartner<Ctx>(async (_req, { params }, partner) => {
  const row = await findOwnCampaign(partner.account, (await params).id);
  if (!row) return NextResponse.json({ error: "not_found" }, { status: 404 });
  return NextResponse.json(await viewCampaign(row), { headers: { "Cache-Control": "no-store" } });
});
