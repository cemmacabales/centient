import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { PARTNER_COOKIE, verifyPartnerToken } from "@/lib/partner/session";
import { listPartnerCampaigns } from "@/lib/partner/campaigns";
import { escrowConfigured } from "@/lib/stellar/escrow";
import { explorerUrl } from "@/lib/stellar/config";
import PartnerSignOut from "@/components/partner/PartnerSignOut";
import CreateCampaignForm from "@/components/partner/CreateCampaignForm";
import CampaignCard from "@/components/partner/CampaignCard";
import { partnerFundingEnabled } from "@/lib/partner/funding";

export const dynamic = "force-dynamic";

export const metadata = { title: "Your campaigns · Centient" };

/**
 * The partner dashboard (#251), behind a SEP-10 session (#245). Amounts come
 * from the escrow contract through Stellar RPC on every load.
 */
export default async function PartnerHome() {
  const token = (await cookies()).get(PARTNER_COOKIE)?.value;
  const session = token ? await verifyPartnerToken(token) : null;
  if (!session) redirect("/partner/sign-in");

  const configured = escrowConfigured();
  const campaigns = configured ? await listPartnerCampaigns(session.account) : [];
  const explorer = explorerUrl();

  return (
    <main className="min-h-dvh bg-surface">
      <div className="mx-auto flex max-w-3xl flex-col gap-6 p-6">
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="font-headline text-2xl font-extrabold tracking-tighter text-primary">Your campaigns</h1>
            <p className="mt-1 break-all font-mono text-xs text-on-surface-variant">{session.account}</p>
          </div>
          <PartnerSignOut />
        </header>

        {!configured ? (
          <p className="rounded-3xl bg-surface-container-lowest p-6 font-body text-sm text-on-surface-variant">
            The campaign escrow isn&rsquo;t set up on this deployment yet.
          </p>
        ) : (
          <>
            <CreateCampaignForm />
            {campaigns.length === 0 ? (
              <p className="px-2 font-body text-sm text-on-surface-variant">No campaigns yet. Create one above, then fund it.</p>
            ) : (
              <section className="flex flex-col gap-4" aria-label="Campaigns">
                {campaigns.map((c) => (
                  <CampaignCard key={c.id} campaign={c} account={session.account} explorer={explorer} fundingOn={partnerFundingEnabled()} />
                ))}
              </section>
            )}
          </>
        )}
        <p className="px-2 font-body text-xs text-on-surface-variant">Stellar testnet. Amounts are read from the escrow contract.</p>
      </div>
    </main>
  );
}
