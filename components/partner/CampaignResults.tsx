import type { PartnerResults } from "@/lib/partner/results";
import { shortHash, usdc, when } from "./format";

function Figure({ label, value, unit, hint }: { label: string; value: string; unit?: string; hint?: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="font-body text-xs text-on-surface-variant">{label}</dt>
      <dd className="font-headline text-xl font-bold tabular-nums tracking-tight text-on-surface">
        {value} {unit && <span className="font-body text-xs font-semibold text-on-surface-variant">{unit}</span>}
      </dd>
      {hint && <p className="font-body text-xs text-on-surface-variant">{hint}</p>}
    </div>
  );
}

/** A filled share of a whole; empty when the whole is zero. */
function Meter({ part, whole, label }: { part: bigint; whole: bigint; label: string }) {
  const pct = whole > 0n ? Number((part * 1000n) / whole) / 10 : 0;
  return (
    <div
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.min(pct, 100)}
      className="h-2 w-full overflow-hidden rounded-full bg-surface-container"
    >
      <div className="h-full rounded-full bg-primary" style={{ width: `${Math.min(pct, 100)}%` }} />
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-4 rounded-3xl bg-surface-container-lowest p-6">
      <h2 className="font-headline text-lg font-bold tracking-tight text-on-surface">{title}</h2>
      {children}
    </section>
  );
}

/** One partner campaign's results (#256). Server-rendered; downloads go through the SEP-10 cookie. */
export default function CampaignResults({ results, explorer }: { results: PartnerResults; explorer: string }) {
  const { campaign, progress, judgments, spend, exports } = results;
  const paid = BigInt(spend.paidUnits);
  const released = BigInt(spend.releasedUnits);
  const credited = BigInt(spend.creditedUnits);

  return (
    <>
      <Section title="Spend">
        {campaign.readError ? (
          <p className="rounded-2xl bg-error-container px-4 py-3 font-body text-sm text-on-error-container">
            Couldn&rsquo;t read this campaign from the escrow just now, so released is unknown, not zero. Reload in a minute.
          </p>
        ) : (
          <>
            <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
              <Figure label="Paid to contributors" value={usdc(paid)} unit="USDC" hint={`${judgments.paid} paid judgments`} />
              <Figure label="Released from escrow" value={usdc(released)} unit="USDC" />
              <Figure label="Still in escrow" value={usdc(campaign.escrowed)} unit="USDC" />
            </dl>
            <Meter part={paid} whole={released} label="Paid out of released" />
            <p className="font-body text-xs text-on-surface-variant">
              {released > 0n
                ? `${usdc(paid)} of ${usdc(released)} USDC released has gone to contributors. Payouts can never exceed what the escrow has released.`
                : "Nothing released yet. Contributors are paid only from released tranches."}
              {credited !== released && released > 0n && ` Centient has credited ${usdc(credited)} USDC of it so far.`}
            </p>
          </>
        )}
      </Section>

      <Section title="Progress">
        {!results.linked ? (
          <p className="font-body text-sm text-on-surface-variant">
            No tasks are running on this campaign yet. Progress shows here once Centient publishes its tasks.
          </p>
        ) : (
          <>
            <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
              <Figure
                label="Judgments"
                value={judgments.total.toLocaleString("en")}
                hint={progress.targetJudgments > 0 ? `of ${progress.targetJudgments.toLocaleString("en")} asked for` : undefined}
              />
              <Figure label="Tasks settled" value={progress.resolvedTasks.toLocaleString("en")} hint={`of ${progress.tasks.toLocaleString("en")} tasks`} />
              <Figure label="Judgments paid" value={judgments.paid.toLocaleString("en")} hint="with a payout on-chain" />
            </dl>
            <Meter part={BigInt(judgments.total)} whole={BigInt(progress.targetJudgments)} label="Judgments collected" />
          </>
        )}
      </Section>

      <Section title="Dataset exports">
        {exports.length === 0 ? (
          <p className="font-body text-sm text-on-surface-variant">No exports yet. Each version appears here once Centient generates it.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-outline-variant/40">
            {exports.map((e) => (
              <li key={e.id} className="flex flex-col gap-2 py-4 first:pt-0 last:pb-0">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h3 className="font-headline text-base font-bold text-on-surface">Version {e.version}</h3>
                  <span className="font-body text-xs text-on-surface-variant">{when(e.createdAt)}</span>
                </div>
                <p className="font-body text-sm text-on-surface-variant">
                  {e.rowCount.toLocaleString("en")} rows · {e.paidRowCount.toLocaleString("en")} with a payout tx
                </p>
                <p className="font-body text-sm">
                  {e.anchor ? (
                    <>
                      <span className="text-on-surface-variant">Anchored on-chain </span>
                      <a href={e.anchor.url} target="_blank" rel="noreferrer" className="font-mono text-xs text-primary underline">
                        {shortHash(e.anchor.txHash)}
                      </a>
                    </>
                  ) : (
                    <span className="text-on-surface-variant">{e.merkleRoot ? "Not anchored yet" : "Empty, so it can’t be anchored"}</span>
                  )}
                </p>
                <div className="flex flex-wrap gap-3">
                  <a
                    href={`/api/partner/campaigns/${campaign.id}/exports/${e.id}?format=jsonl`}
                    className="rounded-full bg-primary px-4 py-2 font-body text-xs font-semibold text-on-primary"
                  >
                    Download JSONL
                  </a>
                  <a
                    href={`/api/partner/campaigns/${campaign.id}/exports/${e.id}?format=csv`}
                    className="rounded-full bg-surface-container px-4 py-2 font-body text-xs font-semibold text-on-surface"
                  >
                    Download CSV
                  </a>
                </div>
                <p className="break-all font-mono text-[11px] text-on-surface-variant">
                  Export id {e.id} · JSONL sha256 {e.jsonlSha256}
                </p>
              </li>
            ))}
          </ul>
        )}
        {exports.some((e) => e.anchor) && (
          <p className="font-body text-xs text-on-surface-variant">
            Check a download against its anchor with <code className="font-mono">npm run export:verify</code>, using the export id above,
            campaign key <span className="break-all font-mono">{campaign.id}</span> and escrow{" "}
            <a href={`${explorer}/contract/${campaign.contractId}`} target="_blank" rel="noreferrer" className="break-all font-mono text-primary underline">
              {campaign.contractId}
            </a>
            .
          </p>
        )}
      </Section>
    </>
  );
}
