import { vi, describe, it, expect, beforeEach } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/admin-auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/admin-auth")>();
  return { ...actual, getAdminSession: vi.fn() };
});

import { GET } from "@/app/api/admin/campaigns/[id]/quality-report/route";
import { getAdminSession, type AdminJWTPayload } from "@/lib/admin-auth";
import { prisma, truncateAll } from "@/tests/helpers/db";
import { createAdminUser, createCampaign, createTask, createUser, makeWallet } from "@/tests/helpers/factories";

let n = 0;
const session = { sub: "a", email: "a@t.com", role: "SUPER_ADMIN", companyName: null } as AdminJWTPayload;
const req = (q = "") => new NextRequest(new URL(`http://localhost/x${q}`));
const p = (id: string) => ({ params: Promise.resolve({ id }) });

async function answer(taskId: string, choice: "A" | "B", over: { status?: string; tier?: number | null; gold?: boolean; passed?: boolean | null; testAccount?: boolean } = {}) {
  const wallet = makeWallet();
  const user = await createUser({ walletAddress: wallet });
  if (over.testAccount) await prisma.user.update({ where: { id: user.id }, data: { isTestAccount: true } });
  return prisma.submission.create({
    data: {
      walletAddress: wallet,
      userId: user.id,
      taskId,
      choice,
      reason: "a reason long enough",
      payoutAmountUnits: 1n,
      payoutStatus: over.status ?? "sent",
      labelerTier: over.tier === undefined ? 0 : over.tier,
      isGoldCheck: over.gold ?? false,
      goldPassed: over.passed ?? null,
    },
  });
}

beforeEach(async () => {
  await truncateAll();
  vi.mocked(getAdminSession).mockReset();
});

describe("quality report (#259)", () => {
  it("refuses without a session", async () => {
    vi.mocked(getAdminSession).mockResolvedValue(null);
    expect((await GET(req(), p("c"))).status).toBe(401);
  });

  it("counts judgments, blocked share, tier mix, agreement and gold checks", async () => {
    vi.mocked(getAdminSession).mockResolvedValue(session);
    const admin = await createAdminUser({ email: `qr-${++n}@t.com` });
    const c = await createCampaign({ adminUserId: admin.id });
    const t1 = await createTask({ campaignId: c.id, prompt: "t1" });
    const t2 = await createTask({ campaignId: c.id, prompt: "t2" });
    const t3 = await createTask({ campaignId: c.id, prompt: "t3" });
    const g = await createTask({ campaignId: c.id, prompt: "gold", isGold: true, goldAnswer: "A" });
    // t1: A, A, B → 2/3. t2: B, B → 1 (unanimous). t3: one answer → not counted.
    await answer(t1.id, "A");
    await answer(t1.id, "A", { tier: 1 });
    await answer(t1.id, "B", { tier: null });
    await answer(t2.id, "B");
    await answer(t2.id, "B", { tier: 1 });
    await answer(t3.id, "A");
    await answer(t2.id, "A", { status: "skipped" }); // blocked: excluded from agreement
    await answer(t2.id, "A", { status: "pending" }); // not settled: excluded from agreement
    await answer(t1.id, "B", { status: "failed" }); // not settled: excluded from agreement
    await answer(g.id, "A", { gold: true, passed: true, status: "skipped" });
    // Test accounts: left out of every figure.
    await answer(t1.id, "B", { testAccount: true });
    await answer(t3.id, "B", { testAccount: true });
    await answer(t2.id, "A", { status: "skipped", testAccount: true });
    await answer(g.id, "B", { gold: true, passed: false, status: "skipped", testAccount: true });
    await answer(g.id, "B", { gold: true, passed: false, status: "skipped" });

    const { report } = await (await GET(req(), p(c.id))).json();
    expect(report.totalJudgments).toBe(9);
    expect(report.blockedJudgments).toBe(1);
    expect(report.blockedShare).toBeCloseTo(1 / 9);
    const judgments = Object.fromEntries(report.tierMix.map((t: { tier: string; judgments: number }) => [t.tier, t.judgments]));
    expect(Object.values(judgments).reduce((a: number, b) => a + (b as number), 0)).toBe(9);
    expect(judgments.unknown).toBe(1);
    expect(report.agreement).toEqual({ tasks: 2, judgments: 5, meanAgreement: (2 / 3 + 1) / 2, unanimousTasks: 1 });
    expect(report.goldChecks).toEqual({ answered: 2, passed: 1, passRate: 0.5 });

    const csv = await (await GET(req("?format=csv"), p(c.id))).text();
    expect(csv).toMatch(/^metric,value\n/);
    expect(csv).toContain("total_judgments,9\n");
    expect(csv).toContain("agreement_mean,0.8333\n");
  });

  it("is all zeros and nulls for a campaign with nothing answered", async () => {
    vi.mocked(getAdminSession).mockResolvedValue(session);
    const admin = await createAdminUser({ email: `qr-${++n}@t.com` });
    const c = await createCampaign({ adminUserId: admin.id });
    const { report } = await (await GET(req(), p(c.id))).json();
    expect(report).toMatchObject({ totalJudgments: 0, blockedShare: null, tierMix: [], goldChecks: { passRate: null } });
    expect(report.agreement.meanAgreement).toBeNull();
  });
});
