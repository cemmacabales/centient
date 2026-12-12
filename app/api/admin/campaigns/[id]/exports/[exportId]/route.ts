// #257: download one export version exactly as it was generated.
//   ?format=jsonl (default) or csv. The headers carry the version, the row
//   count and the SHA-256 of the bytes sent.
import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getAdminSession } from "@/lib/admin-auth";
import { auditLog } from "@/lib/audit";
import { exportableCampaign } from "@/lib/dataset-export/admin-access";

type Params = { params: Promise<{ id: string; exportId: string }> };

export async function GET(req: NextRequest, { params }: Params) {
  const session = await getAdminSession();
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id, exportId } = await params;
  const campaign = await exportableCampaign(session, id);
  if (!campaign) return NextResponse.json({ error: "not_found" }, { status: 404 });

  const format = req.nextUrl.searchParams.get("format") ?? "jsonl";
  if (format !== "jsonl" && format !== "csv") {
    return NextResponse.json({ error: "invalid_format", message: "?format must be jsonl or csv" }, { status: 400 });
  }

  const found = await prisma.datasetExport.findFirst({ where: { id: exportId, campaignId: id } });
  if (!found) return NextResponse.json({ error: "not_found" }, { status: 404 });

  auditLog({
    adminUserId: session.sub,
    action: "export.download",
    targetType: "campaign",
    targetId: id,
    req,
    metadata: { exportId, version: found.version, format, recordCount: found.rowCount, scope: "version" },
  });

  const safeName = campaign.name.replace(/[^a-zA-Z0-9-_]/g, "_");
  const body = format === "csv" ? found.csv : found.jsonl;
  return new NextResponse(body, {
    status: 200,
    headers: {
      "Content-Type": format === "csv" ? "text/csv; charset=utf-8" : "application/x-ndjson; charset=utf-8",
      "Content-Disposition": `attachment; filename="${safeName}_v${found.version}.${format}"`,
      "X-Export-Id": found.id,
      "X-Export-Version": String(found.version),
      "X-Export-Schema": found.schema,
      "X-Total-Records": String(found.rowCount),
      "X-Export-Sha256": format === "csv" ? found.csvSha256 : found.jsonlSha256,
    },
  });
}
