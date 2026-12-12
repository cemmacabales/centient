import { NextResponse } from "next/server";
import { withPartner } from "@/lib/partner/session";
import { findOwnCampaign } from "@/lib/partner/campaigns";
import { partnerResults } from "@/lib/partner/results";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/**
 * GET /api/partner/campaigns/:id/results (#256): progress, judgments, spend
 * (paid against released) and the export versions with their anchor tx.
 */
export const GET = withPartner<Ctx>(async (_req, { params }, partner) => {
  const row = await findOwnCampaign(partner.account, (await params).id);
  if (!row) return NextResponse.json({ error: "not_found" }, { status: 404 });
  return NextResponse.json(await partnerResults(row), { headers: { "Cache-Control": "no-store" } });
});
