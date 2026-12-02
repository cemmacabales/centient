// Admin actions on an escrowed partner campaign: link it to the Centient
// campaign its tranches fund, queue a tranche (#253), refund it (#255).
//
// The checks here give the admin a clear answer before anything is signed;
// the co-signer repeats the ones that matter on its own reads, and the
// contract has the last word.
import prisma from "@/lib/prisma";
import { createEscrowClient, EscrowError, readCampaign } from "@/lib/stellar/escrow";
import { runAdminCall, type AdminCallDeps } from "@/lib/stellar/escrow/admin-call";
import { WalletCallUnconfirmed } from "@/lib/stellar/escrow/wallet-call";
import { indexNow } from "@/lib/partner/funding";

export type AdminRefusal =
  | "not_found"
  | "never_funded"
  | "closed"
  | "release_pending"
  | "above_cap"
  | "above_balance"
  | "invalid_amount"
  | "nothing_to_refund"
  | "campaign_not_found"
  | "already_linked"
  | "not_linked"
  | "link_is_permanent";

export const ADMIN_MESSAGES: Record<AdminRefusal, string> = {
  not_found: "No partner campaign with this id.",
  never_funded: "The partner hasn't funded this campaign yet, so there is nothing to release.",
  closed: "This campaign was refunded or reclaimed. It takes no more tranches.",
  release_pending: "A tranche is already queued. It must execute (24 h after queueing) before the next.",
  above_cap: "The tranche is above the cap the partner set.",
  above_balance: "The tranche is above what the campaign still holds.",
  invalid_amount: "Enter a positive USDC amount with at most 7 decimals.",
  nothing_to_refund:
    "Nothing to refund: the campaign holds no unreleased USDC. Nothing was signed or sent.",
  campaign_not_found: "No Centient campaign with this id.",
  already_linked: "That Centient campaign is already funded by another partner campaign.",
  link_is_permanent:
    "This partner campaign already funds another Centient campaign. The link can't change: its releases and its payout limit follow it.",
  not_linked:
    "Link this partner campaign to the Centient campaign it funds first. A tranche released while unlinked would credit no campaign.",
};

export type AdminResult =
  | { ok: true; hash: string; ledger: number; amount: string }
  | { ok: true; noop: true; message: string }
  | { ok: false; reason: AdminRefusal; message: string }
  | { ok: false; reason: "unconfirmed"; hash: string; message: string };

function refuse(reason: AdminRefusal): AdminResult {
  return { ok: false, reason, message: ADMIN_MESSAGES[reason] };
}

async function chainFor(id: string, needsLink = false) {
  const row = await prisma.partnerCampaign.findUnique({ where: { id } });
  if (!row || (needsLink && !row.campaignId)) return { row, chain: null };
  const chain = await readCampaign(id, createEscrowClient({ env: { ...process.env, ESCROW_CONTRACT_ID: row.contractId } }));
  return { row, chain };
}

async function run(
  call: Parameters<typeof runAdminCall>[0],
  contractId: string,
  deps?: AdminCallDeps,
): Promise<AdminResult> {
  try {
    const sent = await runAdminCall(call, deps);
    await indexNow(contractId);
    return { ok: true, hash: sent.hash, ledger: sent.ledger, amount: String(sent.result ?? "") };
  } catch (error) {
    if (error instanceof WalletCallUnconfirmed) {
      return { ok: false, reason: "unconfirmed", hash: error.hash, message: "Sent, not confirmed yet. Check the hash before trying again." };
    }
    if (error instanceof EscrowError && error.contractError === "ReleasePending") return refuse("release_pending");
    throw error;
  }
}

/** #253: queue `amountUnits` from partner campaign `id` for release in 24 h. */
export async function queueTranche(id: string, amountUnits: bigint, deps?: AdminCallDeps): Promise<AdminResult> {
  if (amountUnits <= 0n) return refuse("invalid_amount");
  const { row, chain } = await chainFor(id, true);
  if (!row) return refuse("not_found");
  // The release credits the linked campaign once, when it is indexed; a link
  // made afterwards can't backfill it.
  if (!row.campaignId) return refuse("not_linked");
  if (!chain) return refuse("never_funded");
  if (chain.closed) return refuse("closed");
  if (BigInt(chain.queued) > 0n) return refuse("release_pending");
  if (amountUnits > BigInt(chain.tranche_cap)) return refuse("above_cap");
  const escrowed = BigInt(chain.funded) - BigInt(chain.released) - BigInt(chain.returned);
  if (amountUnits > escrowed) return refuse("above_balance");
  return run({ method: "queue_release", campaign: id, amountUnits }, row.contractId, deps);
}

/**
 * #255: return the unreleased balance to the recorded funder and close the
 * campaign. With nothing unreleased it's a no-op: nothing is signed or sent.
 */
export async function refundEscrow(id: string, deps?: AdminCallDeps): Promise<AdminResult> {
  const { row, chain } = await chainFor(id);
  if (!row) return refuse("not_found");
  if (!chain) return { ok: true, noop: true, message: ADMIN_MESSAGES.nothing_to_refund };
  if (chain.closed) return refuse("closed");
  const escrowed = BigInt(chain.funded) - BigInt(chain.released) - BigInt(chain.returned);
  if (escrowed <= 0n) return { ok: true, noop: true, message: ADMIN_MESSAGES.nothing_to_refund };
  return run({ method: "refund", campaign: id }, row.contractId, deps);
}

/**
 * Link partner campaign `id` to the Centient campaign its released tranches
 * fund. Set once: the claim only succeeds while the link is still empty, and
 * it holds the campaign row's lock, which the campaign DELETE route takes too,
 * so neither a competing link nor a delete can slip in between.
 */
export async function linkCampaign(id: string, campaignId: string): Promise<{ ok: true } | { ok: false; reason: AdminRefusal; message: string }> {
  const fail = (reason: AdminRefusal) => ({ ok: false as const, reason, message: ADMIN_MESSAGES[reason] });
  try {
    return await prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "campaigns" WHERE "id" = ${campaignId} FOR UPDATE`;
      const row = await tx.partnerCampaign.findUnique({ where: { id }, select: { campaignId: true } });
      if (!row) return fail("not_found");
      if (row.campaignId) return row.campaignId === campaignId ? { ok: true as const } : fail("link_is_permanent");
      if (locked.length === 0) return fail("campaign_not_found");
      const claimed = await tx.partnerCampaign.updateMany({ where: { id, campaignId: null }, data: { campaignId } });
      if (claimed.count === 1) return { ok: true as const };
      // Another link won between the read and the claim.
      const now = await tx.partnerCampaign.findUnique({ where: { id }, select: { campaignId: true } });
      return now?.campaignId === campaignId ? { ok: true as const } : fail("link_is_permanent");
    });
  } catch (error) {
    // campaignId is unique: another partner campaign already funds it.
    if ((error as { code?: string }).code === "P2002") return fail("already_linked");
    throw error;
  }
}
