import { NextRequest } from "next/server";
import { answer, superAdmin } from "@/lib/partner/admin-route";
import { refundEscrow } from "@/lib/partner/escrow-admin";

export const dynamic = "force-dynamic";

/**
 * #255: return the unreleased balance to the recorded funder (ops key + policy
 * co-signer). Only for escrowed partner campaigns; a Centient campaign that
 * isn't escrowed keeps #163's ledger refund.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await superAdmin();
  if (auth.error) return auth.error;
  const { id } = await params;
  return answer(req, auth.session.sub, "escrow.refund", id, () => refundEscrow(id));
}
