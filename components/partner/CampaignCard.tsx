import Link from "next/link";
import type { PartnerCampaignView } from "@/lib/partner/campaigns";
import ReclaimButton from "./ReclaimButton";
import FundButton from "./FundButton";
import { usdc, when } from "./format";

const STATUS: Record<PartnerCampaignView["status"], { label: string; className: string }> = {
  not_funded: { label: "Not funded yet", className: "bg-surface-container text-on-surface-variant" },
  funded: { label: "Funded", className: "bg-primary-container/40 text-on-primary-container" },
  closed: { label: "Closed", className: "bg-surface-container-high text-on-surface-variant" },
};

function Amount({ label, units, hint }: { label: string; units: string; hint?: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="font-body text-xs text-on-surface-variant">{label}</dt>
      <dd className="font-headline text-xl font-bold tabular-nums tracking-tight text-on-surface">
        {usdc(units)} <span className="font-body text-xs font-semibold text-on-surface-variant">USDC</span>
      </dd>
      {hint && <p className="font-body text-xs text-on-surface-variant">{hint}</p>}
    </div>
  );
}

/** One partner campaign; every amount is read from the escrow contract (#251). */
export default function CampaignCard({
  campaign,
  account,
  explorer,
  fundingOn,
}: {
  campaign: PartnerCampaignView;
  account: string;
  explorer: string;
  fundingOn: boolean;
}) {
  const status = STATUS[campaign.status];
  const queued = BigInt(campaign.queued) > 0n;
  const remaining = BigInt(campaign.budget) - BigInt(campaign.funded);
  return (
    <article className="flex flex-col gap-5 rounded-3xl bg-surface-container-lowest p-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-headline text-lg font-bold tracking-tight text-on-surface">{campaign.name}</h3>
          <p className="mt-0.5 font-body text-xs text-on-surface-variant">
            Budget {usdc(campaign.budget)} USDC · tranches up to {usdc(campaign.onChainCap ?? campaign.trancheCap)} USDC
          </p>
        </div>
        <span className={`rounded-full px-3 py-1 font-body text-xs font-semibold ${status.className}`}>{status.label}</span>
      </header>

      {campaign.readError ? (
        <p className="rounded-2xl bg-error-container px-4 py-3 font-body text-sm text-on-error-container">
          Couldn&rsquo;t read this campaign from the escrow just now. Its amounts are unknown, not zero; reload in a minute.
        </p>
      ) : (
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
          <Amount label="In escrow" units={campaign.escrowed} />
          <Amount
            label="Queued tranche"
            units={campaign.queued}
            hint={queued && campaign.earliestRelease ? `Can be released from ${when(campaign.earliestRelease)}` : "None queued"}
          />
          <Amount label="Released" units={campaign.released} />
        </dl>
      )}

      <footer className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-4">
          <Link href={`/partner/campaigns/${campaign.id}`} className="font-body text-sm font-semibold text-primary underline">
            Results and exports
          </Link>
          <a
            href={`${explorer}/contract/${campaign.contractId}`}
            target="_blank"
            rel="noreferrer"
            className="font-body text-xs text-primary underline"
          >
            Check it on stellar.expert
          </a>
        </div>
        <div className="flex flex-wrap items-start gap-3">
          {fundingOn && campaign.status !== "closed" && !campaign.readError && remaining > 0n && (
            <FundButton campaignId={campaign.id} account={account} remaining={remaining.toString()} />
          )}
          {campaign.status === "funded" && BigInt(campaign.escrowed) > 0n && (
            <ReclaimButton campaignId={campaign.id} account={account} escrowed={campaign.escrowed} />
          )}
        </div>
      </footer>
    </article>
  );
}
