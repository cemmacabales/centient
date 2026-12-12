# Campaign quality report

A per-campaign report built only from what Centient already records for each
judgment. Download it from the admin campaign page (**Export → Quality report
(CSV)**), or as JSON from `GET /api/admin/campaigns/<id>/quality-report`.

Every figure is one of the queries below, with `:campaign` as the campaign id.
Run the same query against the database and you get the same number.

Judgments from accounts marked as test accounts (automated or team) are left out
of every figure, the same as in the [dataset export](dataset-export.md#test-accounts).

## Metrics

| Metric | Meaning |
|---|---|
| `total_judgments` | Non-gold judgments in the campaign. |
| `blocked_judgments`, `blocked_share` | Judgments the quality guard accepted but blocked from payout (payout status `skipped`, for example the same-side bias guard), and their share of the total. |
| `tier_judgments:<tier>`, `tier_share:<tier>` | Judgments per contributor tier at answer time. `unknown` means the judgment was answered before tiers were recorded (#202). |
| `agreement_mean` | Mean per-task majority agreement: for each task with at least 2 settled judgments (payout status `sent`, `confirmed` or `accrued`, the set `computeIAA` counts), the larger of the A and B counts divided by both together, then averaged over those tasks. 1 means everyone agreed, 0.5 an even split. |
| `agreement_tasks`, `agreement_judgments`, `agreement_unanimous_tasks` | How many tasks and judgments that mean covers, and how many of those tasks were unanimous. |
| `gold_checks_answered`, `gold_checks_passed`, `gold_pass_rate` | Gold checks answered in this campaign and how many matched the known answer. |

Shares are 0–1 with 4 decimals. A share with nothing to divide by is empty.

### Why majority agreement

The agreement metric is per-task majority agreement, the same measure the
payout worker already stores on a resolved task (`tasks.agreementScore`,
`lib/quality.ts`). It needs only the A/B choices Centient records, so it works
on any campaign with at least two answers per task. Pilot tasks also don't have
to be resolved first.

Kappa-style statistics need each contributor to rate many of the same items,
which these campaigns don't guarantee.

It counts the same settled judgments as `computeIAA`, so it agrees with the
stored task scores, except on tasks a test account answered: the stored score
still counts that answer. Blocked, pending and failed judgments are left out: the
guard already judged blocked ones unreliable, and a pending payout may still
fail. Gold checks are reported separately as the quality check against a
known answer.

## Queries

```sql
-- Q1 totals and blocked
SELECT COUNT(*) AS total,
       COUNT(*) FILTER (WHERE s."payoutStatus" = 'skipped') AS blocked
FROM "submissions" s JOIN "tasks" t ON t."id" = s."taskId" JOIN "users" u ON u."id" = s."userId"
WHERE t."campaignId" = :campaign AND s."isGoldCheck" = false AND u."isTestAccount" = false;

-- Q2 tier mix
SELECT s."labelerTier" AS tier, COUNT(*) AS n
FROM "submissions" s JOIN "tasks" t ON t."id" = s."taskId" JOIN "users" u ON u."id" = s."userId"
WHERE t."campaignId" = :campaign AND s."isGoldCheck" = false AND u."isTestAccount" = false
GROUP BY s."labelerTier" ORDER BY s."labelerTier" NULLS LAST;

-- Q3 per-task majority agreement over settled judgments
WITH per_task AS (
  SELECT s."taskId",
         COUNT(*) FILTER (WHERE s."choice" = 'A') AS a,
         COUNT(*) FILTER (WHERE s."choice" = 'B') AS b
  FROM "submissions" s JOIN "tasks" t ON t."id" = s."taskId" JOIN "users" u ON u."id" = s."userId"
  WHERE t."campaignId" = :campaign AND s."isGoldCheck" = false AND u."isTestAccount" = false
    AND s."payoutStatus" IN ('sent', 'confirmed', 'accrued')
  GROUP BY s."taskId"
)
SELECT COUNT(*) AS tasks,
       COALESCE(SUM(a + b), 0) AS judgments,
       AVG(GREATEST(a, b)::float8 / (a + b)) AS mean,
       COUNT(*) FILTER (WHERE a = 0 OR b = 0) AS unanimous
FROM per_task WHERE a + b >= 2;

-- Q4 gold checks
SELECT COUNT(*) AS answered, COUNT(*) FILTER (WHERE s."goldPassed" = true) AS passed
FROM "submissions" s JOIN "tasks" t ON t."id" = s."taskId" JOIN "users" u ON u."id" = s."userId"
WHERE t."campaignId" = :campaign AND s."isGoldCheck" = true AND u."isTestAccount" = false;
```

Tier numbers map to names in `lib/gamification/tiers.ts`.
