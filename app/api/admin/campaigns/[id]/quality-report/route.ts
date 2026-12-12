// #259: a campaign's quality report. ?format=json (default) or csv.
import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getAdminSession } from "@/lib/admin-auth";
import { buildQualityReport, qualityReportCsv } from "@/lib/quality-report";

type Params = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: Params) {
  const session = await getAdminSession();
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await params;
  const where = session.role === "SUPER_ADMIN" ? { id } : { id, adminUserId: session.sub };
  const campaign = await prisma.campaign.findFirst({ where, select: { id: true, name: true } });
  if (!campaign) return NextResponse.json({ error: "not_found" }, { status: 404 });

  const format = req.nextUrl.searchParams.get("format") ?? "json";
  if (format !== "json" && format !== "csv") {
    return NextResponse.json({ error: "invalid_format", message: "?format must be json or csv" }, { status: 400 });
  }
  const report = await buildQualityReport(id);
  if (format === "json") return NextResponse.json({ report });

  const safeName = campaign.name.replace(/[^a-zA-Z0-9-_]/g, "_");
  return new NextResponse(qualityReportCsv(report), {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${safeName}_quality_${report.generatedAt.slice(0, 10)}.csv"`,
    },
  });
}
