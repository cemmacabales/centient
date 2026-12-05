import { NextRequest, NextResponse } from "next/server";
import { auditLog } from "@/lib/audit";
import { superAdmin } from "@/lib/partner/admin-route";
import { linkCampaign } from "@/lib/partner/escrow-admin";

export const dynamic = "force-dynamic";

/** Link a partner campaign to the Centient campaign its released tranches fund (#253). */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await superAdmin();
  if (auth.error) return auth.error;
  const { id } = await params;
  const body = (await req.json().catch(() => null)) as { campaignId?: unknown } | null;
  if (typeof body?.campaignId !== "string" || !body.campaignId) {
    return NextResponse.json({ error: "invalid_campaign" }, { status: 400 });
  }
  const result = await linkCampaign(id, body.campaignId);
  await auditLog({ adminUserId: auth.session.sub, action: "escrow.link", targetType: "partner_campaign", targetId: id, req, metadata: { campaignId: body.campaignId, ...result } });
  if (!result.ok) return NextResponse.json({ error: result.reason, message: result.message }, { status: result.reason === "not_found" || result.reason === "campaign_not_found" ? 404 : 409 });
  return NextResponse.json(result);
}
