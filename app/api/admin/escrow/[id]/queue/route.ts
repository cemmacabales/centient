import { NextRequest, NextResponse } from "next/server";
import { answer, superAdmin } from "@/lib/partner/admin-route";
import { ADMIN_MESSAGES, queueTranche } from "@/lib/partner/escrow-admin";
import { parseAmount } from "@/lib/partner/funding";

export const dynamic = "force-dynamic";

/** #253: queue a tranche (USDC, e.g. "1.5") for release in 24 h. Ops key + policy co-signer. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await superAdmin();
  if (auth.error) return auth.error;
  const { id } = await params;
  const body = (await req.json().catch(() => null)) as { amount?: unknown } | null;
  const amount = parseAmount(body?.amount);
  if (!amount) return NextResponse.json({ error: "invalid_amount", message: ADMIN_MESSAGES.invalid_amount }, { status: 400 });
  return answer(req, auth.session.sub, "escrow.queue_release", id, () => queueTranche(id, amount));
}
