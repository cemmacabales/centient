// #256: a partner downloads one export version of its own campaign, byte for
// byte as generated (#257), so `npm run export:verify` (#264) matches it.
//   ?format=jsonl (default) or csv
import { NextResponse } from "next/server";
import { withPartner } from "@/lib/partner/session";
import { findOwnCampaign } from "@/lib/partner/campaigns";
import { findPartnerExport } from "@/lib/partner/results";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string; exportId: string }> };

export const GET = withPartner<Ctx>(async (req, { params }, partner) => {
  const { id, exportId } = await params;
  const format = req.nextUrl.searchParams.get("format") ?? "jsonl";
  if (format !== "jsonl" && format !== "csv") {
    return NextResponse.json({ error: "invalid_format", message: "?format must be jsonl or csv" }, { status: 400 });
  }
  const row = await findOwnCampaign(partner.account, id);
  if (!row) return NextResponse.json({ error: "not_found" }, { status: 404 });
  const found = await findPartnerExport(row.campaignId, exportId);
  if (!found) return NextResponse.json({ error: "not_found" }, { status: 404 });

  const safeName = row.name.replace(/[^a-zA-Z0-9-_]/g, "_");
  return new NextResponse(format === "csv" ? found.csv : found.jsonl, {
    status: 200,
    headers: {
      "Content-Type": format === "csv" ? "text/csv; charset=utf-8" : "application/x-ndjson; charset=utf-8",
      "Content-Disposition": `attachment; filename="${safeName}_v${found.version}.${format}"`,
      "Cache-Control": "no-store",
      "X-Export-Id": found.id,
      "X-Export-Version": String(found.version),
      "X-Export-Schema": found.schema,
      "X-Total-Records": String(found.rowCount),
      "X-Export-Sha256": format === "csv" ? found.csvSha256 : found.jsonlSha256,
    },
  });
});
