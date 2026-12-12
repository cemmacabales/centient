import { vi, describe, it, expect, beforeEach } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/audit", () => ({ auditLog: vi.fn() }));
vi.mock("@/lib/admin-auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/admin-auth")>();
  return { ...actual, getAdminSession: vi.fn() };
});

import { GET as list, POST as create } from "@/app/api/admin/campaigns/[id]/exports/route";
import { GET as download } from "@/app/api/admin/campaigns/[id]/exports/[exportId]/route";
import { getAdminSession, type AdminJWTPayload } from "@/lib/admin-auth";
import { sha256Hex } from "@/lib/dataset-export/format";
import { prisma, truncateAll } from "@/tests/helpers/db";
import { createAdminUser, createCampaign as makeCampaign, createTask, createUser, makeWallet } from "@/tests/helpers/factories";

let admins = 0;
async function createCampaign(over: { adminUserId?: string } = {}) {
  const adminUserId = over.adminUserId ?? (await createAdminUser({ email: `exports-${++admins}@test.com` })).id;
  return makeCampaign({ adminUserId });
}

const PAID_HASH = "d3".repeat(32);

function session(over: Partial<AdminJWTPayload> = {}): AdminJWTPayload {
  return { sub: "admin-test-id", email: "a@test.com", role: "SUPER_ADMIN", companyName: null, ...over } as AdminJWTPayload;
}

function req(path: string, method = "GET"): NextRequest {
  return new NextRequest(new URL(`http://localhost${path}`), { method });
}

const p = (id: string) => ({ params: Promise.resolve({ id }) });
const pe = (id: string, exportId: string) => ({ params: Promise.resolve({ id, exportId }) });

async function judgment(campaignId: string, over: { payoutStatus?: string; payoutTxHash?: string | null; isGoldCheck?: boolean; testAccount?: boolean } = {}) {
  const wallet = makeWallet();
  const user = await createUser({ walletAddress: wallet });
  if (over.testAccount) await prisma.user.update({ where: { id: user.id }, data: { isTestAccount: true } });
  const task = await createTask({ campaignId, prompt: `Prompt ${makeWallet()}` });
  return prisma.submission.create({
    data: {
      walletAddress: wallet,
      userId: user.id,
      taskId: task.id,
      choice: "A",
      reason: "A long enough reason for the test",
      payoutAmountUnits: 1_000_000n,
      payoutStatus: over.payoutStatus ?? "pending",
      payoutTxHash: over.payoutTxHash ?? null,
      isGoldCheck: over.isGoldCheck ?? false,
    },
  });
}

beforeEach(async () => {
  await truncateAll();
  vi.mocked(getAdminSession).mockReset();
});

describe("versioned exports (#257)", () => {
  it("refuses without an admin session", async () => {
    vi.mocked(getAdminSession).mockResolvedValue(null);
    expect((await create(req("/x", "POST"), p("c"))).status).toBe(401);
    expect((await list(req("/x"), p("c"))).status).toBe(401);
    expect((await download(req("/x"), pe("c", "e"))).status).toBe(401);
  });

  it("hides another company's campaign", async () => {
    const owner = await createAdminUser({ email: `owner-${++admins}@test.com` });
    const campaign = await createCampaign({ adminUserId: owner.id });
    vi.mocked(getAdminSession).mockResolvedValue(session({ sub: "someone-else", role: "COMPANY_ADMIN" as AdminJWTPayload["role"] }));
    expect((await create(req("/x", "POST"), p(campaign.id))).status).toBe(404);
  });

  it("stores a version whose paid rows all carry the tx hash and link, and downloads it byte for byte", async () => {
    const campaign = await createCampaign();
    vi.mocked(getAdminSession).mockResolvedValue(session());
    const paid = await judgment(campaign.id, { payoutStatus: "sent", payoutTxHash: PAID_HASH });
    await judgment(campaign.id); // unpaid
    await judgment(campaign.id, { payoutStatus: "needs_reconciliation", payoutTxHash: "ee".repeat(32) }); // fate unknown: no link
    await judgment(campaign.id, { isGoldCheck: true }); // gold checks aren't exported

    const res = await create(req("/x", "POST"), p(campaign.id));
    expect(res.status).toBe(201);
    const { export: v1 } = await res.json();
    expect(v1).toMatchObject({ version: 1, schema: "centient.export.v2", rowCount: 3, paidRowCount: 1 });

    const file = await download(req(`/x?format=jsonl`), pe(campaign.id, v1.id));
    expect(file.status).toBe(200);
    const body = await file.text();
    expect(sha256Hex(body)).toBe(v1.jsonlSha256);
    expect(file.headers.get("X-Export-Sha256")).toBe(v1.jsonlSha256);
    const rows = body.trim().split("\n").map((l) => JSON.parse(l));
    const paidRow = rows.find((r) => r.judgment_id === paid.id);
    expect(paidRow.payout_tx_hash).toBe(PAID_HASH);
    expect(paidRow.payout_tx_url).toBe(`https://stellar.expert/explorer/testnet/tx/${PAID_HASH}`);
    expect(rows.filter((r) => r.payout_tx_hash !== null)).toHaveLength(1);

    const csv = await download(req(`/x?format=csv`), pe(campaign.id, v1.id));
    expect(sha256Hex(await csv.text())).toBe(v1.csvSha256);
    expect((await download(req(`/x?format=xml`), pe(campaign.id, v1.id))).status).toBe(400);
  });

  it("leaves test accounts out, and marking one later changes only the next version", async () => {
    const campaign = await createCampaign();
    vi.mocked(getAdminSession).mockResolvedValue(session());
    const real = await judgment(campaign.id, { payoutStatus: "sent", payoutTxHash: PAID_HASH });
    const later = await judgment(campaign.id);
    await judgment(campaign.id, { payoutStatus: "sent", payoutTxHash: "aa".repeat(32), testAccount: true });

    const v1 = (await (await create(req("/x", "POST"), p(campaign.id))).json()).export;
    expect(v1).toMatchObject({ rowCount: 2, paidRowCount: 1 });

    await prisma.user.update({ where: { id: later.userId }, data: { isTestAccount: true } });
    const v2 = (await (await create(req("/x", "POST"), p(campaign.id))).json()).export;
    expect(v2).toMatchObject({ version: 2, rowCount: 1 });
    const ids = async (id: string) =>
      (await (await download(req("/x?format=jsonl"), pe(campaign.id, id))).text()).trim().split("\n").map((l) => JSON.parse(l).judgment_id);
    expect(await ids(v2.id)).toEqual([real.id]);
    expect(await ids(v1.id)).toHaveLength(2);
  });

  it("the same judgments give a byte-identical export; a new payout gives a new hash in the next version", async () => {
    const campaign = await createCampaign();
    vi.mocked(getAdminSession).mockResolvedValue(session());
    const sub = await judgment(campaign.id);
    await judgment(campaign.id);

    const v1 = (await (await create(req("/x", "POST"), p(campaign.id))).json()).export;
    const v2 = (await (await create(req("/x", "POST"), p(campaign.id))).json()).export;
    expect(v2.version).toBe(2);
    expect(v2.jsonlSha256).toBe(v1.jsonlSha256);
    expect(v2.csvSha256).toBe(v1.csvSha256);

    await prisma.submission.update({ where: { id: sub.id }, data: { payoutStatus: "confirmed", payoutTxHash: PAID_HASH } });
    const v3 = (await (await create(req("/x", "POST"), p(campaign.id))).json()).export;
    expect(v3).toMatchObject({ version: 3, paidRowCount: 1 });
    expect(v3.jsonlSha256).not.toBe(v1.jsonlSha256);

    // v1 still downloads exactly as first generated.
    const again = await download(req(`/x`), pe(campaign.id, v1.id));
    expect(sha256Hex(await again.text())).toBe(v1.jsonlSha256);

    const listed = await (await list(req("/x"), p(campaign.id))).json();
    expect(listed.exports.map((e: { version: number }) => e.version)).toEqual([3, 2, 1]);
    expect(listed.exports[0].jsonl).toBeUndefined();
  });

  it("numbers concurrent versions without a clash", async () => {
    const campaign = await createCampaign();
    vi.mocked(getAdminSession).mockResolvedValue(session());
    await judgment(campaign.id);
    const results = await Promise.all([1, 2, 3].map(() => create(req("/x", "POST"), p(campaign.id))));
    expect(results.map((r) => r.status)).toEqual([201, 201, 201]);
    const versions = (await prisma.datasetExport.findMany({ where: { campaignId: campaign.id } })).map((e) => e.version).sort();
    expect(versions).toEqual([1, 2, 3]);
  });

  it("a version of another campaign doesn't download under this one", async () => {
    const a = await createCampaign();
    const b = await createCampaign();
    vi.mocked(getAdminSession).mockResolvedValue(session());
    const v = (await (await create(req("/x", "POST"), p(a.id))).json()).export;
    expect((await download(req("/x"), pe(b.id, v.id))).status).toBe(404);
  });
});
