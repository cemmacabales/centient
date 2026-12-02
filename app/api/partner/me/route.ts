import { NextResponse } from "next/server";
import { withPartner } from "@/lib/partner/session";

export const dynamic = "force-dynamic";

/** GET /api/partner/me — the signed-in partner's account and session expiry (#245). */
export const GET = withPartner(async (_req, _context, partner) =>
  NextResponse.json(
    { account: partner.account, expiresAt: partner.expiresAt.toISOString() },
    { headers: { "Cache-Control": "no-store" } },
  ),
);
