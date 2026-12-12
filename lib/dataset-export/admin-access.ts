// Which campaigns an admin may export (#257): a super admin any, a company
// admin only their own. Same rule as the v1 export route.
import prisma from "@/lib/prisma";
import { assertExportAllowed, type AdminJWTPayload } from "@/lib/admin-auth";

export async function exportableCampaign(session: AdminJWTPayload, campaignId: string) {
  const where = session.role === "SUPER_ADMIN" ? { id: campaignId } : { id: campaignId, adminUserId: session.sub };
  const campaign = await prisma.campaign.findFirst({ where, select: { id: true, name: true } });
  if (campaign) assertExportAllowed(session, campaign.id);
  return campaign;
}
