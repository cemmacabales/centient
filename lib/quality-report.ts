// Per-campaign quality report (#259), built only from what the judgment model
// already records. Each figure is one documented SQL query
// (docs/quality-report.md), so it reconciles by running the same query.
// Test accounts (users.isTestAccount) are left out of every figure, as in the exports.
import prisma from "@/lib/prisma";
import { labelerTierName } from "@/lib/gamification/tiers";
import { SETTLED_STATUSES } from "@/lib/constants";

export interface QualityReport {
  campaignId: string;
  generatedAt: string;
  /** Non-gold judgments in the campaign. */
  totalJudgments: number;
  /** Judgments the quality guard accepted but blocked from payout (payout status `skipped`). */
  blockedJudgments: number;
  blockedShare: number | null;
  /** Judgments per contributor tier at answer time; `unknown` before tiers existed (#202). */
  tierMix: { tier: string; judgments: number; share: number }[];
  /** Mean per-task majority agreement over tasks with at least 2 settled judgments (sent, confirmed, accrued). */
  agreement: { tasks: number; judgments: number; meanAgreement: number | null; unanimousTasks: number };
  /** Gold checks answered in this campaign and how many passed. */
  goldChecks: { answered: number; passed: number; passRate: number | null };
}

const share = (part: number, whole: number) => (whole > 0 ? part / whole : null);

export async function buildQualityReport(campaignId: string, now = new Date()): Promise<QualityReport> {
  // Q1: totals and blocked judgments.
  const [totals] = await prisma.$queryRaw<{ total: bigint; blocked: bigint }[]>`
    SELECT COUNT(*) AS total,
           COUNT(*) FILTER (WHERE s."payoutStatus" = 'skipped') AS blocked
    FROM "submissions" s JOIN "tasks" t ON t."id" = s."taskId" JOIN "users" u ON u."id" = s."userId"
    WHERE t."campaignId" = ${campaignId} AND s."isGoldCheck" = false AND u."isTestAccount" = false
  `;

  // Q2: tier mix.
  const tiers = await prisma.$queryRaw<{ tier: number | null; n: bigint }[]>`
    SELECT s."labelerTier" AS tier, COUNT(*) AS n
    FROM "submissions" s JOIN "tasks" t ON t."id" = s."taskId" JOIN "users" u ON u."id" = s."userId"
    WHERE t."campaignId" = ${campaignId} AND s."isGoldCheck" = false AND u."isTestAccount" = false
    GROUP BY s."labelerTier" ORDER BY s."labelerTier" NULLS LAST
  `;

  // Q3: per-task majority agreement over settled judgments: the statuses
  // computeIAA and the payout worker count (SETTLED_STATUSES), so a blocked,
  // pending or failed judgment never sways it.
  const [agree] = await prisma.$queryRaw<{ tasks: bigint; judgments: bigint; mean: number | null; unanimous: bigint }[]>`
    WITH per_task AS (
      SELECT s."taskId",
             COUNT(*) FILTER (WHERE s."choice" = 'A') AS a,
             COUNT(*) FILTER (WHERE s."choice" = 'B') AS b
      FROM "submissions" s JOIN "tasks" t ON t."id" = s."taskId" JOIN "users" u ON u."id" = s."userId"
      WHERE t."campaignId" = ${campaignId} AND s."isGoldCheck" = false AND u."isTestAccount" = false AND s."payoutStatus" = ANY(${[...SETTLED_STATUSES]})
      GROUP BY s."taskId"
    )
    SELECT COUNT(*) AS tasks,
           COALESCE(SUM(a + b), 0) AS judgments,
           AVG(GREATEST(a, b)::float8 / (a + b)) AS mean,
           COUNT(*) FILTER (WHERE a = 0 OR b = 0) AS unanimous
    FROM per_task WHERE a + b >= 2
  `;

  // Q4: gold checks.
  const [gold] = await prisma.$queryRaw<{ answered: bigint; passed: bigint }[]>`
    SELECT COUNT(*) AS answered, COUNT(*) FILTER (WHERE s."goldPassed" = true) AS passed
    FROM "submissions" s JOIN "tasks" t ON t."id" = s."taskId" JOIN "users" u ON u."id" = s."userId"
    WHERE t."campaignId" = ${campaignId} AND s."isGoldCheck" = true AND u."isTestAccount" = false
  `;

  const total = Number(totals.total);
  const blocked = Number(totals.blocked);
  const answered = Number(gold.answered);
  const passed = Number(gold.passed);
  return {
    campaignId,
    generatedAt: now.toISOString(),
    totalJudgments: total,
    blockedJudgments: blocked,
    blockedShare: share(blocked, total),
    tierMix: tiers.map((t) => ({
      tier: t.tier === null ? "unknown" : (labelerTierName(t.tier) ?? `tier ${t.tier}`),
      judgments: Number(t.n),
      share: share(Number(t.n), total) ?? 0,
    })),
    agreement: {
      tasks: Number(agree.tasks),
      judgments: Number(agree.judgments),
      meanAgreement: agree.mean === null ? null : Number(agree.mean),
      unanimousTasks: Number(agree.unanimous),
    },
    goldChecks: { answered, passed, passRate: share(passed, answered) },
  };
}

const pct = (v: number | null) => (v === null ? "" : v.toFixed(4));

/** The report as a two-column CSV (metric,value). */
export function qualityReportCsv(r: QualityReport): string {
  const rows: [string, string | number][] = [
    ["campaign_id", r.campaignId],
    ["generated_at", r.generatedAt],
    ["total_judgments", r.totalJudgments],
    ["blocked_judgments", r.blockedJudgments],
    ["blocked_share", pct(r.blockedShare)],
    ...r.tierMix.flatMap((t): [string, string | number][] => [
      [`tier_judgments:${t.tier}`, t.judgments],
      [`tier_share:${t.tier}`, pct(t.share)],
    ]),
    ["agreement_tasks", r.agreement.tasks],
    ["agreement_judgments", r.agreement.judgments],
    ["agreement_mean", pct(r.agreement.meanAgreement)],
    ["agreement_unanimous_tasks", r.agreement.unanimousTasks],
    ["gold_checks_answered", r.goldChecks.answered],
    ["gold_checks_passed", r.goldChecks.passed],
    ["gold_pass_rate", pct(r.goldChecks.passRate)],
  ];
  const field = (v: string | number) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  return `metric,value\n${rows.map(([k, v]) => `${field(k)},${field(v)}`).join("\n")}\n`;
}
