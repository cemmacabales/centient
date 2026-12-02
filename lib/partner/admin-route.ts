// Shared plumbing for the admin escrow routes (#253, #255): SUPER_ADMIN only,
// every action audited, refusals as 409 with the reason and a message.
import { NextRequest, NextResponse } from "next/server";
import { getAdminSession } from "@/lib/admin-auth";
import { auditLog } from "@/lib/audit";
import { EscrowError } from "@/lib/stellar/escrow";
import { CoSignerUnavailableError, CoSignerCapError } from "@/lib/stellar/cosigner-errors";
import type { AdminResult } from "./escrow-admin";

export async function superAdmin() {
  const session = await getAdminSession();
  if (!session) return { error: NextResponse.json({ error: "unauthorized" }, { status: 401 }) };
  if (session.role !== "SUPER_ADMIN") return { error: NextResponse.json({ error: "forbidden" }, { status: 403 }) };
  return { session };
}

export async function answer(
  req: NextRequest,
  adminUserId: string,
  action: string,
  targetId: string,
  work: () => Promise<AdminResult>,
): Promise<NextResponse> {
  let result: AdminResult;
  try {
    result = await work();
  } catch (error) {
    // The co-signer said "not now", or refused on the merits, or the contract did.
    const status = error instanceof CoSignerUnavailableError || error instanceof CoSignerCapError ? 503 : 409;
    const message = error instanceof Error ? error.message : String(error);
    await auditLog({ adminUserId, action, targetType: "partner_campaign", targetId, req, metadata: { refused: message } });
    return NextResponse.json(
      { error: error instanceof EscrowError ? (error.contractError ?? "escrow_error") : "refused", message, hash: (error as EscrowError).hash },
      { status },
    );
  }
  await auditLog({ adminUserId, action, targetType: "partner_campaign", targetId, req, metadata: JSON.parse(JSON.stringify(result)) });
  if (!result.ok) return NextResponse.json({ error: result.reason, message: result.message, ...("hash" in result ? { hash: result.hash } : {}) }, { status: result.reason === "unconfirmed" ? 202 : result.reason === "not_found" ? 404 : 409 });
  return NextResponse.json(result);
}
