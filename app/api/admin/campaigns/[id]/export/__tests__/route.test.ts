import { vi, describe, it, expect, beforeEach } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/audit", () => ({ auditLog: vi.fn() }));
vi.mock("@/lib/admin-auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/admin-auth")>();
  return { ...actual, getAdminSession: vi.fn() };
});

import { GET } from "@/app/api/admin/campaigns/[id]/export/route";
import { getAdminSession, type AdminJWTPayload } from "@/lib/admin-auth";
import { prisma, truncateAll } from "@/tests/helpers/db";
import { createCampaign, createTask, createUser } from "@/tests/helpers/factories";

async function judgment(campaignId: string, isTestAccount: boolean) {
  const user = await createUser();
  if (isTestAccount) await prisma.user.update({ where: { id: user.id }, data: { isTestAccount } });
  const task = await createTask({ campaignId, prompt: `Prompt for ${user.id}` });
  return prisma.submission.create({
    data: {
      walletAddress: user.walletAddress,
      userId: user.id,
      taskId: task.id,
      choice: "A",
      reason: "A long enough reason for the test",
      payoutAmountUnits: 1n,
      payoutStatus: "sent",
    },
  });
}

beforeEach(async () => {
  await truncateAll();
  vi.mocked(getAdminSession).mockResolvedValue({ sub: "a", email: "a@t.com", role: "SUPER_ADMIN", companyName: null } as AdminJWTPayload);
});

describe("GET /api/admin/campaigns/[id]/export", () => {
  it("leaves test accounts' judgments out of the file and the debug counts", async () => {
    const campaign = await createCampaign();
    const real = await judgment(campaign.id, false);
    await judgment(campaign.id, true);
    const get = (q: string) =>
      GET(new NextRequest(new URL(`http://localhost/x${q}`)), { params: Promise.resolve({ id: campaign.id }) });

    const rows = (await (await get("")).text()).trim().split("\n").map((l) => JSON.parse(l));
    expect(rows.map((r) => r.id)).toEqual([real.id]);
    expect(await (await get("?debug=1")).json()).toMatchObject({ recordsFound: 1, totalSubs: 1, totalSubsAny: 2 });
  });
});
