import prisma from "@/lib/prisma";
import { requireRoleForPage } from "@/lib/admin-auth";
import { viewCampaign } from "@/lib/partner/campaigns";
import EscrowActions from "@/components/admin/EscrowActions";
import { usdc, when } from "@/components/partner/format";

export const dynamic = "force-dynamic";

/**
 * Escrowed partner campaigns (#253, #255): what each holds on-chain, and the
 * payout account's actions on it. Queue and refund carry the ops signature and
 * the policy co-signer's, which it gives only after its own RPC read.
 */
export default async function AdminEscrowPage() {
  await requireRoleForPage("SUPER_ADMIN");
  const rows = await prisma.partnerCampaign.findMany({
    orderBy: { createdAt: "desc" },
    take: 50,
    include: { campaign: { select: { id: true, name: true } } },
  });
  const views = await Promise.all(rows.map((r) => viewCampaign(r)));

  return (
    <div className="space-y-6">
      <header>
        <div className="font-label text-[11px] font-bold uppercase tracking-[0.2em] text-outline">
          Testnet escrow · payout account actions
        </div>
        <h1 className="mt-1 font-headline text-3xl font-extrabold tracking-tight text-on-surface">Escrow</h1>
        <p className="mt-2 max-w-2xl font-body text-sm text-on-surface-variant">
          A tranche executes 24 h after it is queued, then lands in the payout account and credits the linked
          Centient campaign. A refund returns what is unreleased to the partner who funded it and closes the
          campaign. Campaigns that aren&apos;t escrowed keep the ledger refund on their own page.
        </p>
      </header>

      {views.length === 0 ? (
        <p className="font-body text-sm text-on-surface-variant">No partner campaigns yet.</p>
      ) : (
        <ul className="space-y-4">
          {views.map((v, i) => (
            <li key={v.id} className="rounded-2xl border border-outline-variant/40 bg-surface-container-low p-5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="font-headline text-lg font-bold text-on-surface">{v.name}</h2>
                <span className="font-label text-xs uppercase tracking-wider text-outline">{v.status.replace("_", " ")}</span>
              </div>
              <p className="mt-1 break-all font-mono text-xs text-outline">{v.id}</p>
              {v.readError ? (
                <p className="mt-3 text-sm text-error">Couldn&apos;t read the contract: {v.readError}</p>
              ) : (
                <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-1 font-body text-sm sm:grid-cols-4">
                  <dt className="text-outline">Escrowed</dt>
                  <dd className="text-on-surface">{usdc(v.escrowed)} USDC</dd>
                  <dt className="text-outline">Released</dt>
                  <dd className="text-on-surface">{usdc(v.released)} USDC</dd>
                  <dt className="text-outline">Tranche cap</dt>
                  <dd className="text-on-surface">{usdc(v.onChainCap ?? v.trancheCap)} USDC</dd>
                  <dt className="text-outline">Queued</dt>
                  <dd className="text-on-surface">
                    {BigInt(v.queued) > 0n
                      ? `${usdc(v.queued)} USDC, from ${v.earliestRelease ? when(v.earliestRelease) : "?"}`
                      : "none"}
                  </dd>
                </dl>
              )}
              <p className="mt-2 font-body text-sm text-on-surface-variant">
                Funds:{" "}
                {rows[i].campaign ? (
                  <a className="font-semibold text-primary hover:underline" href={`/admin/campaigns/${rows[i].campaign!.id}`}>
                    {rows[i].campaign!.name}
                  </a>
                ) : (
                  "no Centient campaign linked yet"
                )}
              </p>
              <EscrowActions id={v.id} status={v.status} hasQueued={BigInt(v.queued || "0") > 0n} linked={Boolean(rows[i].campaignId)} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
