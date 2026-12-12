// #257: versioned dataset exports (v2) for one campaign.
//   GET  lists the campaign's versions (newest first), without file bytes.
//   POST builds the export from the campaign's judgments now and stores it
//        as the next version. A partner escrow campaign's version is then
//        anchored on-chain (#258); if that fails the version stands, with
//        `anchorError`, and …/[exportId]/anchor retries it.
import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getAdminSession } from "@/lib/admin-auth";
import { auditLog } from "@/lib/audit";
import { exportableCampaign } from "@/lib/dataset-export/admin-access";
import { createExportVersion, ExportTooLargeError, exportSummarySelect } from "@/lib/dataset-export/versions";
import { anchorExport } from "@/lib/dataset-export/anchor";
import { escrowConfigured } from "@/lib/stellar/escrow";
import { explorerUrl } from "@/lib/stellar/config";
import { txUrl } from "@/lib/dataset-export/format";

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Params) {
  const session = await getAdminSession();
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await params;
  const campaign = await exportableCampaign(session, id);
  if (!campaign) return NextResponse.json({ error: "not_found" }, { status: 404 });

  const exports = await prisma.datasetExport.findMany({
    where: { campaignId: id },
    orderBy: { version: "desc" },
    select: exportSummarySelect,
  });
  const partner = await prisma.partnerCampaign.findUnique({ where: { campaignId: id }, select: { id: true } });
  return NextResponse.json({
    // Anchoring needs a partner escrow campaign and a configured escrow here.
    anchorable: Boolean(partner) && escrowConfigured(),
    exports: exports.map((e) => ({ ...e, anchorTxUrl: e.anchorTxHash ? txUrl(explorerUrl(), e.anchorTxHash) : null })),
  });
}

export async function POST(req: NextRequest, { params }: Params) {
  const session = await getAdminSession();
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await params;
  const campaign = await exportableCampaign(session, id);
  if (!campaign) return NextResponse.json({ error: "not_found" }, { status: 404 });

  try {
    let created = await createExportVersion(id, session.sub);
    let anchorError: string | undefined;
    const partner = await prisma.partnerCampaign.findUnique({ where: { campaignId: id }, select: { id: true } });
    if (partner && created.merkleRoot && escrowConfigured()) {
      try {
        created = await anchorExport(created.id);
      } catch (err) {
        anchorError = (err as Error).message;
        console.warn(`[exports] anchoring export ${created.id} failed:`, anchorError);
      }
    }
    auditLog({
      adminUserId: session.sub,
      action: "export.version_created",
      targetType: "campaign",
      targetId: id,
      req,
      metadata: {
        exportId: created.id,
        version: created.version,
        rowCount: created.rowCount,
        jsonlSha256: created.jsonlSha256,
        merkleRoot: created.merkleRoot,
        anchorTxHash: created.anchorTxHash,
      },
    });
    return NextResponse.json({ export: created, ...(anchorError ? { anchorError } : {}) }, { status: 201 });
  } catch (err) {
    if (err instanceof ExportTooLargeError) {
      return NextResponse.json({ error: "export_too_large", message: err.message }, { status: 413 });
    }
    throw err;
  }
}
