// #258: anchor an export version's Merkle root through the escrow contract.
// Creating a version anchors it already when the campaign is a partner escrow
// campaign; this is the retry when that didn't go through.
import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getAdminSession } from "@/lib/admin-auth";
import { auditLog } from "@/lib/audit";
import { exportableCampaign } from "@/lib/dataset-export/admin-access";
import { anchorExport, AnchorUnavailableError } from "@/lib/dataset-export/anchor";
import { EscrowConfigError, EscrowError } from "@/lib/stellar/escrow";

type Params = { params: Promise<{ id: string; exportId: string }> };

export async function POST(req: NextRequest, { params }: Params) {
  const session = await getAdminSession();
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id, exportId } = await params;
  const campaign = await exportableCampaign(session, id);
  if (!campaign) return NextResponse.json({ error: "not_found" }, { status: 404 });
  const owned = await prisma.datasetExport.findFirst({ where: { id: exportId, campaignId: id }, select: { id: true } });
  if (!owned) return NextResponse.json({ error: "not_found" }, { status: 404 });

  try {
    const anchored = await anchorExport(exportId);
    auditLog({
      adminUserId: session.sub,
      action: "export.anchored",
      targetType: "campaign",
      targetId: id,
      req,
      metadata: { exportId, root: anchored.merkleRoot, txHash: anchored.anchorTxHash },
    });
    return NextResponse.json({ export: anchored });
  } catch (err) {
    if (err instanceof AnchorUnavailableError) {
      return NextResponse.json({ error: "anchor_unavailable", message: err.message }, { status: err.status });
    }
    if (err instanceof EscrowConfigError) {
      return NextResponse.json({ error: "anchor_unavailable", message: "no escrow is configured here" }, { status: 503 });
    }
    if (err instanceof EscrowError) {
      return NextResponse.json({ error: "anchor_failed", message: err.message }, { status: 502 });
    }
    throw err;
  }
}
