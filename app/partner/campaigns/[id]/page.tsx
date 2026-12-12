import Link from "next/link";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { PARTNER_COOKIE, verifyPartnerToken } from "@/lib/partner/session";
import { findOwnCampaign } from "@/lib/partner/campaigns";
import { partnerResults } from "@/lib/partner/results";
import { escrowConfigured } from "@/lib/stellar/escrow";
import { explorerUrl } from "@/lib/stellar/config";
import PartnerSignOut from "@/components/partner/PartnerSignOut";
import CampaignResults from "@/components/partner/CampaignResults";

export const dynamic = "force-dynamic";

export const metadata = { title: "Campaign results · Centient" };

/**
 * A partner campaign's results (#256), behind a SEP-10 session (#245):
 * progress, judgments, spend against released tranches, and the dataset
 * export versions with their on-chain anchor.
 */
export default async function PartnerCampaignResults({ params }: { params: Promise<{ id: string }> }) {
  const token = (await cookies()).get(PARTNER_COOKIE)?.value;
  const session = token ? await verifyPartnerToken(token) : null;
  if (!session) redirect("/partner/sign-in");
  if (!escrowConfigured()) redirect("/partner");

  const row = await findOwnCampaign(session.account, (await params).id);
  if (!row) notFound();
  const results = await partnerResults(row);

  return (
    <main className="min-h-dvh bg-surface">
      <div className="mx-auto flex max-w-3xl flex-col gap-6 p-6">
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <Link href="/partner" className="font-body text-xs text-primary underline">
              Your campaigns
            </Link>
            <h1 className="mt-1 font-headline text-2xl font-extrabold tracking-tighter text-primary">{row.name}</h1>
            <p className="mt-1 break-all font-mono text-xs text-on-surface-variant">{session.account}</p>
          </div>
          <PartnerSignOut />
        </header>

        <CampaignResults results={results} explorer={explorerUrl()} />

        <p className="px-2 font-body text-xs text-on-surface-variant">
          Stellar testnet. Released is read from the escrow contract; progress, judgments and payouts from Centient&rsquo;s ledger.
        </p>
      </div>
    </main>
  );
}
