import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { Keypair } from "@stellar/stellar-sdk";
import { prisma, truncateAll } from "@/tests/helpers/db";
import { createCampaign } from "@/tests/helpers/factories";
import { ADMIN_MESSAGES, linkCampaign, queueTranche } from "@/lib/partner/escrow-admin";
import { getAdminSession, type AdminJWTPayload } from "@/lib/admin-auth";
import { DELETE } from "@/app/api/admin/campaigns/[id]/route";

vi.mock("@/lib/audit", () => ({ auditLog: vi.fn() }));
vi.mock("@/lib/admin-auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/admin-auth")>();
  return { ...actual, getAdminSession: vi.fn() };
});

// #253 (Codex on #298): a tranche can't be queued for a partner campaign that
// isn't linked to the Centient campaign it funds. A release credits the linked
// campaign once, when indexed, so a link made later couldn't backfill it.

const CONTRACT = "CDR5R7WRYSOTL5SWFL66L3N5ZRKODU6K3NFRX4V4TNCXPTFDNLDNIXUU";

beforeEach(async () => {
  await truncateAll();
  await prisma.partnerCampaign.deleteMany();
});

async function partnerCampaign() {
  return prisma.partnerCampaign.create({
    data: { partnerAccount: Keypair.random().publicKey(), contractId: CONTRACT, name: "p", budgetUnits: 10n, trancheCapUnits: 5n },
  });
}

describe("queueTranche needs a linked campaign", () => {
  it("refuses an unlinked campaign before reading the chain or signing anything", async () => {
    const row = await partnerCampaign();
    expect(await queueTranche(row.id, 1n)).toEqual({ ok: false, reason: "not_linked", message: ADMIN_MESSAGES.not_linked });
  });

  it("links a partner campaign to one Centient campaign, and not to one another partner already funds", async () => {
    const a = await partnerCampaign();
    const b = await partnerCampaign();
    const campaign = await createCampaign();
    expect(await linkCampaign(a.id, campaign.id)).toEqual({ ok: true });
    expect((await linkCampaign(b.id, campaign.id)).ok).toBe(false);
    expect((await linkCampaign(a.id, "no-such-campaign")).ok).toBe(false);
  });

  it("keeps a link once set: the same campaign again is fine, another is refused", async () => {
    const a = await partnerCampaign();
    const first = await createCampaign();
    const second = await createCampaign({ adminUserId: first.adminUserId });
    expect(await linkCampaign(a.id, first.id)).toEqual({ ok: true });
    expect(await linkCampaign(a.id, first.id)).toEqual({ ok: true });
    expect(await linkCampaign(a.id, second.id)).toMatchObject({ ok: false, reason: "link_is_permanent" });
    expect((await prisma.partnerCampaign.findUniqueOrThrow({ where: { id: a.id } })).campaignId).toBe(first.id);
  });

  it("two links racing for one partner campaign: exactly one wins", async () => {
    const a = await partnerCampaign();
    const first = await createCampaign();
    const second = await createCampaign({ adminUserId: first.adminUserId });
    const results = await Promise.all([linkCampaign(a.id, first.id), linkCampaign(a.id, second.id)]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual([expect.objectContaining({ reason: "link_is_permanent" })]);
    const winner = (await prisma.partnerCampaign.findUniqueOrThrow({ where: { id: a.id } })).campaignId;
    expect([first.id, second.id]).toContain(winner);
  });

  it("a link and a delete racing on one campaign: never a deleted campaign with a lost link", async () => {
    for (let i = 0; i < 5; i++) {
      const a = await partnerCampaign();
      const campaign = await createCampaign({ adminUserId: (await prisma.adminUser.findFirst())?.id });
      const admin = await prisma.adminUser.findUniqueOrThrow({ where: { id: campaign.adminUserId } });
      vi.mocked(getAdminSession).mockResolvedValue({ sub: admin.id, email: admin.email, role: "SUPER_ADMIN", companyName: null } as AdminJWTPayload);
      const [link, del] = await Promise.all([
        linkCampaign(a.id, campaign.id),
        DELETE(new NextRequest(`http://localhost/api/admin/campaigns/${campaign.id}`, { method: "DELETE" }), { params: Promise.resolve({ id: campaign.id }) }),
      ]);
      const exists = (await prisma.campaign.count({ where: { id: campaign.id } })) === 1;
      const row = await prisma.partnerCampaign.findUniqueOrThrow({ where: { id: a.id } });
      if (link.ok) {
        // The link won: the campaign survives and keeps it.
        expect(exists).toBe(true);
        expect(row.campaignId).toBe(campaign.id);
        expect(del.status).toBe(409);
      } else {
        // The delete won: the link was refused, nothing points at a deleted campaign.
        expect(exists).toBe(false);
        expect(del.status).toBe(204);
        expect(row.campaignId).toBeNull();
      }
    }
  });

  it("an escrow-funded Centient campaign can't be deleted", async () => {
    const a = await partnerCampaign();
    const campaign = await createCampaign();
    await linkCampaign(a.id, campaign.id);
    const admin = await prisma.adminUser.findUniqueOrThrow({ where: { id: campaign.adminUserId } });
    vi.mocked(getAdminSession).mockResolvedValue({ sub: admin.id, email: admin.email, role: "SUPER_ADMIN", companyName: null } as AdminJWTPayload);
    const res = await DELETE(new NextRequest(`http://localhost/api/admin/campaigns/${campaign.id}`, { method: "DELETE" }), {
      params: Promise.resolve({ id: campaign.id }),
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "escrow_funded", partnerCampaignId: a.id });
    expect(await prisma.campaign.count({ where: { id: campaign.id } })).toBe(1);
  });
});
