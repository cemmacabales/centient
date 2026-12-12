import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getAdminSession, assertExportAllowed, type AdminJWTPayload } from "@/lib/admin-auth";
import { auditLog } from "@/lib/audit";
import { labelerTierName } from "@/lib/gamification/tiers";

type ExportFormat = "json" | "csv" | "txt";
type SplitValue = "train" | "test" | "validation" | "all";

function hashForSplit(id: string): number {
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    const char = id.charCodeAt(i);
    hash = (hash << 5) - hash + char;
    hash = hash & hash;
  }
  return Math.abs(hash);
}

function assignSplit(id: string): "train" | "test" | "validation" {
  const h = hashForSplit(id);
  const r = h % 100;
  if (r < 80) return "train";
  if (r < 90) return "test";
  return "validation";
}

function escapeCsv(value: string): string {
  if (value.includes(",") || value.includes('"') || value.includes("\n") || value.includes("\r")) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getAdminSession();
  if (!session) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const { id } = await params;

  const where = session.role === "SUPER_ADMIN"
    ? { id }
    : { id, adminUserId: session.sub };

  const campaign = await prisma.campaign.findFirst({
    where,
    select: { id: true, name: true },
  });

  if (!campaign) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }

  assertExportAllowed(session, campaign.id);

  const rawFormat = req.nextUrl.searchParams.get("format");
  const format: ExportFormat = (rawFormat as ExportFormat) ?? "json";
  if (!["json", "csv", "txt"].includes(format)) {
    return NextResponse.json(
      { error: "invalid_format", message: "?format must be json, csv, or txt" },
      { status: 400 }
    );
  }

  const splitParam = (req.nextUrl.searchParams.get("split") ?? "all") as SplitValue;
  if (!["train", "test", "validation", "all"].includes(splitParam)) {
    return NextResponse.json(
      { error: "invalid_split", message: "?split must be train, test, validation, or all" },
      { status: 400 }
    );
  }

  const limit = Math.min(Number(req.nextUrl.searchParams.get("limit") ?? "50000"), 50000);

  const records = await prisma.submission.findMany({
    where: {
      isGoldCheck: false,
      user: { isTestAccount: false },
      task: { campaignId: id },
    },
    include: {
      task: {
        select: {
          prompt: true,
          responseA: true,
          responseB: true,
          category: true,
          modelA: true,
          modelB: true,
        },
      },
    },
    orderBy: { createdAt: "asc" },
    take: limit,
  });

  console.log("[export] campaignId:", id, "| role:", session.role, "| records found:", records.length);

  if (req.nextUrl.searchParams.get("debug") === "1") {
    return NextResponse.json({
      campaignId: id,
      role: session.role,
      adminUserId: session.sub,
      recordsFound: records.length,
      tasksWithSubs: await prisma.task.count({ where: { campaignId: id } }),
      totalSubs: await prisma.submission.count({ where: { isGoldCheck: false, user: { isTestAccount: false }, task: { campaignId: id } } }),
      totalSubsAny: await prisma.submission.count({ where: { task: { campaignId: id } } }),
    });
  }

  const filtered = splitParam === "all"
    ? records
    : records.filter((s) => assignSplit(s.id) === splitParam);

  auditLog({
    adminUserId: session.sub,
    action: "export.download",
    targetType: "campaign",
    targetId: campaign.id,
    req,
    metadata: {
      format,
      split: splitParam,
      limit,
      recordCount: filtered.length,
      scope: "campaign",
    },
  });

  const safeName = campaign.name.replace(/[^a-zA-Z0-9-_]/g, "_");
  const dateStr = new Date().toISOString().slice(0, 10);

  if (format === "csv") {
    const headers = [
      "id", "prompt", "chosen", "rejected", "category", "chosen_side",
      "reason", "model_chosen", "model_rejected", "labeler", "labeler_tier", "tx_hash", "created_at",
    ];
    const rows = filtered.map((s) => {
      const chosen = s.choice === "A" ? s.task.responseA : s.task.responseB;
      const rejected = s.choice === "A" ? s.task.responseB : s.task.responseA;
      const chosenModel = s.choice === "A" ? s.task.modelA : s.task.modelB;
      const rejectedModel = s.choice === "A" ? s.task.modelB : s.task.modelA;
      return [
        s.id,
        s.task.prompt,
        chosen,
        rejected,
        s.task.category ?? "",
        s.choice,
        s.reason,
        chosenModel ?? "",
        rejectedModel ?? "",
        s.walletAddress ?? "",
        labelerTierName(s.labelerTier) ?? "",
        s.payoutTxHash ?? "",
        s.createdAt.toISOString(),
      ].map(escapeCsv).join(",");
    });
    const csv = [headers.join(","), ...rows].join("\n");
    return new NextResponse(csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv",
        "Content-Disposition": `attachment; filename="${safeName}_${dateStr}.csv"`,
        "X-Total-Records": String(filtered.length),
      },
    });
  }

  if (format === "txt") {
    const sections = filtered.map((s, i) => {
      const chosen = s.choice === "A" ? s.task.responseA : s.task.responseB;
      const rejected = s.choice === "A" ? s.task.responseB : s.task.responseA;
      return `--- Record ${i + 1} ---
ID: ${s.id}
Prompt: ${s.task.prompt}
Chosen (${s.choice}): ${chosen}
Rejected: ${rejected}
Reason: ${s.reason}
Category: ${s.task.category ?? "N/A"}
Labeler: ${s.walletAddress}
Labeler tier: ${labelerTierName(s.labelerTier) ?? "N/A"}
Created: ${s.createdAt.toISOString()}
`;
    });
    const txt = sections.join("\n");
    return new NextResponse(txt, {
      status: 200,
      headers: {
        "Content-Type": "text/plain",
        "Content-Disposition": `attachment; filename="${safeName}_${dateStr}.txt"`,
        "X-Total-Records": String(filtered.length),
      },
    });
  }

  const lines = filtered.map((s) => {
    const chosen = s.choice === "A" ? s.task.responseA : s.task.responseB;
    const rejected = s.choice === "A" ? s.task.responseB : s.task.responseA;
    const chosenModel = s.choice === "A" ? s.task.modelA : s.task.modelB;
    const rejectedModel = s.choice === "A" ? s.task.modelB : s.task.modelA;

    return JSON.stringify({
      prompt: s.task.prompt,
      chosen,
      rejected,
      id: s.id,
      category: s.task.category ?? null,
      chosen_side: s.choice,
      reason: s.reason,
      model_chosen: chosenModel ?? null,
      model_rejected: rejectedModel ?? null,
      labeler: s.walletAddress,
      labeler_tier: labelerTierName(s.labelerTier),
      tx_hash: s.payoutTxHash ?? null,
      created_at: s.createdAt.toISOString(),
      split: assignSplit(s.id),
    });
  });

  const jsonl = lines.join("\n");

  return new NextResponse(jsonl, {
    status: 200,
    headers: {
      "Content-Type": "application/x-ndjson",
      "Content-Disposition": `attachment; filename="${safeName}_${dateStr}.jsonl"`,
      "X-Total-Records": String(filtered.length),
    },
  });
}
