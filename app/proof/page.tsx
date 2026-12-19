import Link from "next/link";
import { loadProofData } from "@/lib/proof";
import { unitsToUsdcDisplay } from "@/lib/stellar/config";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Proof of payment · Centient",
  description:
    "Every payout Centient has sent to contributors, read live from the Stellar ledger, and the USDC held in campaign escrow.",
};

const PAGE_SIZE = 50;

const short = (value: string) => `${value.slice(0, 6)}…${value.slice(-4)}`;
const usdc = (units: string | null) => (units === null ? "—" : unitsToUsdcDisplay(BigInt(units)));
const when = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", {
    timeZone: "UTC",
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }) + " UTC";

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="rounded-3xl bg-surface-container-lowest p-5">
      <div className="font-label text-[11px] font-bold uppercase tracking-[0.2em] text-outline">{label}</div>
      <div className="mt-2 font-headline text-3xl font-extrabold tracking-tight text-on-surface">{value}</div>
      {note ? <div className="mt-1 font-body text-xs text-on-surface-variant">{note}</div> : null}
    </div>
  );
}

/**
 * The public proof-of-payment page (#262). Payouts come from Horizon's
 * payments feed for the payout account, escrow balances from the contract
 * through Stellar RPC. Every line links to stellar.expert, so anyone can check
 * it against the ledger.
 */
export default async function ProofPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string }>;
}) {
  const { page: pageParam } = await searchParams;
  const data = await loadProofData();
  const view = data.payouts;
  const explorer = view?.explorer ?? "https://stellar.expert/explorer/testnet";

  const pages = view ? Math.max(1, Math.ceil(view.payouts.length / PAGE_SIZE)) : 1;
  const requested = Number(pageParam);
  const page = Number.isInteger(requested) && requested >= 1 && requested <= pages ? requested : 1;
  const rows = view ? view.payouts.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE) : [];

  return (
    <main className="min-h-dvh bg-surface">
      <div className="mx-auto flex max-w-4xl flex-col gap-8 px-5 py-10">
        <header>
          <Link href="/" className="font-label text-xs font-bold uppercase tracking-[0.2em] text-outline hover:text-on-surface">
            Centient
          </Link>
          <h1 className="mt-2 font-headline text-4xl font-extrabold tracking-tighter text-on-surface">Proof of payment</h1>
          <p className="mt-3 max-w-2xl font-body text-on-surface-variant">
            Every USDC payout Centient has sent to contributors, read live from the Stellar ledger, and the USDC
            partners hold in campaign escrow. Each line links to stellar.expert, so you can check it yourself.
            {view?.network === "testnet" || !view ? " Stellar testnet: these are test funds." : ""}
          </p>
        </header>

        {/* ---- payouts ---- */}
        {data.payoutsError ? (
          <p className="rounded-3xl bg-surface-container-lowest p-6 font-body text-sm text-on-surface-variant" data-testid="payouts-unavailable">
            {data.payoutsError === "unconfigured"
              ? "Payouts aren't configured on this deployment."
              : "The payout history couldn't be read from Horizon just now. Try again in a minute."}
          </p>
        ) : view ? (
          <>
            <section aria-label="Totals" className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <Stat label="Paid to contributors" value={`${usdc(view.shown.units)} ${view.asset.code}`} />
              <Stat label="Payouts" value={view.shown.payouts.toLocaleString("en")} />
              <Stat label="Wallets paid" value={view.shown.wallets.toLocaleString("en")} />
            </section>
            <p className="-mt-4 font-body text-xs text-on-surface-variant" data-testid="reconciliation">
              Horizon has {view.horizon.payouts.toLocaleString("en")} payouts totalling {usdc(view.horizon.units)}{" "}
              {view.asset.code} from the{" "}
              <a className="underline" href={`${explorer}/account/${view.account}`} target="_blank" rel="noreferrer">
                payout account {short(view.account)}
              </a>
              . {view.excluded.payouts.toLocaleString("en")} of them ({usdc(view.excluded.units)} {view.asset.code}) went to
              the team, QA and demo wallets on the <a className="underline" href="#excluded">exclusion list</a>; the rest are
              listed here. Synced {when(view.syncedAt)}
              {view.complete ? "." : ", still catching up with Horizon."}
            </p>
          </>
        ) : null}

        {/* ---- escrow ---- */}
        <section aria-labelledby="escrow-heading">
          <h2 id="escrow-heading" className="font-headline text-xl font-extrabold tracking-tight text-on-surface">
            Campaign escrow
          </h2>
          <p className="mt-1 font-body text-sm text-on-surface-variant">
            Live from the escrow contract&rsquo;s <code>balance()</code> through Stellar RPC. Partners fund a campaign
            into the contract; it releases USDC to the payout account in capped tranches.
          </p>
          {data.escrowError ? (
            <p className="mt-3 font-body text-sm text-on-surface-variant">
              {data.escrowError === "unconfigured" ? "The escrow isn't set up on this deployment." : "The escrow couldn't be read just now."}
            </p>
          ) : data.escrow && data.escrow.campaigns.length > 0 ? (
            <div className="mt-3 overflow-x-auto rounded-3xl bg-surface-container-lowest">
              <table className="w-full font-body text-sm">
                <thead>
                  <tr className="text-left font-label text-[11px] uppercase tracking-[0.15em] text-outline">
                    <th className="px-4 py-3">Campaign</th>
                    <th className="px-4 py-3 text-right">In escrow</th>
                    <th className="px-4 py-3 text-right">Released</th>
                    <th className="px-4 py-3 text-right">Returned</th>
                    <th className="px-4 py-3">Contract</th>
                  </tr>
                </thead>
                <tbody>
                  {data.escrow.campaigns.map((c) => (
                    <tr key={c.campaign} className="border-t border-outline-variant/40" data-testid="escrow-row">
                      <td className="px-4 py-3">
                        {c.name}
                        {c.status === "closed" ? <span className="ml-2 text-xs text-outline">closed</span> : null}
                        {c.status === "unknown" ? <span className="ml-2 text-xs text-amber-800">couldn&rsquo;t read</span> : null}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums">{usdc(c.escrowed)}</td>
                      <td className="px-4 py-3 text-right tabular-nums">{usdc(c.released)}</td>
                      <td className="px-4 py-3 text-right tabular-nums">{usdc(c.returned)}</td>
                      <td className="px-4 py-3 font-mono text-xs">
                        <a className="underline" href={`${explorer}/contract/${c.contractId}`} target="_blank" rel="noreferrer">
                          {short(c.contractId)}
                        </a>
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t border-outline-variant font-semibold">
                    <td className="px-4 py-3">Total</td>
                    <td className="px-4 py-3 text-right tabular-nums">{usdc(data.escrow.totalEscrowed)}</td>
                    <td className="px-4 py-3 text-right tabular-nums">{usdc(data.escrow.totalReleased)}</td>
                    <td colSpan={2} />
                  </tr>
                </tfoot>
              </table>
            </div>
          ) : (
            <p className="mt-3 font-body text-sm text-on-surface-variant">No campaign has been funded into escrow yet.</p>
          )}
        </section>

        {/* ---- payout list ---- */}
        {view ? (
          <section aria-labelledby="payouts-heading">
            <h2 id="payouts-heading" className="font-headline text-xl font-extrabold tracking-tight text-on-surface">
              Payouts
            </h2>
            <p className="mt-1 font-body text-sm text-on-surface-variant">Newest first, from Horizon.</p>
            <div className="mt-3 overflow-x-auto rounded-3xl bg-surface-container-lowest">
              <table className="w-full font-body text-sm">
                <thead>
                  <tr className="text-left font-label text-[11px] uppercase tracking-[0.15em] text-outline">
                    <th className="px-4 py-3">Time</th>
                    <th className="px-4 py-3">Wallet</th>
                    <th className="px-4 py-3 text-right">Amount</th>
                    <th className="px-4 py-3">Transaction</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((p) => (
                    <tr key={p.id} className="border-t border-outline-variant/40" data-testid="payout-row">
                      <td className="whitespace-nowrap px-4 py-2.5 text-on-surface-variant">{when(p.at)}</td>
                      <td className="px-4 py-2.5 font-mono text-xs">
                        <a className="underline" href={`${explorer}/account/${p.wallet}`} target="_blank" rel="noreferrer">
                          {short(p.wallet)}
                        </a>
                      </td>
                      <td className="px-4 py-2.5 text-right tabular-nums">
                        {unitsToUsdcDisplay(p.units)} {view.asset.code}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-xs">
                        <a className="underline" href={`${explorer}/tx/${p.tx}`} target="_blank" rel="noreferrer">
                          {short(p.tx)}
                        </a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {pages > 1 ? (
              <nav aria-label="Payout pages" className="mt-3 flex items-center justify-between font-label text-sm">
                {page > 1 ? <Link href={`/proof?page=${page - 1}`} className="underline">← Newer</Link> : <span />}
                <span className="text-on-surface-variant">
                  Page {page} of {pages}
                </span>
                {page < pages ? <Link href={`/proof?page=${page + 1}`} className="underline">Older →</Link> : <span />}
              </nav>
            ) : null}

            <details className="mt-6 rounded-3xl bg-surface-container-lowest p-5">
              <summary className="cursor-pointer font-headline text-base font-bold text-on-surface">
                Paid wallets ({view.wallets.length.toLocaleString("en")})
              </summary>
              <table className="mt-3 w-full font-body text-sm">
                <thead>
                  <tr className="text-left font-label text-[11px] uppercase tracking-[0.15em] text-outline">
                    <th className="py-2">Wallet</th>
                    <th className="py-2 text-right">Payouts</th>
                    <th className="py-2 text-right">Total</th>
                    <th className="py-2">First paid</th>
                  </tr>
                </thead>
                <tbody>
                  {view.wallets.map((w) => (
                    <tr key={w.wallet} className="border-t border-outline-variant/40">
                      <td className="py-2 font-mono text-xs">
                        <a className="underline" href={`${explorer}/account/${w.wallet}`} target="_blank" rel="noreferrer">
                          {short(w.wallet)}
                        </a>
                      </td>
                      <td className="py-2 text-right tabular-nums">{w.payouts}</td>
                      <td className="py-2 text-right tabular-nums">{usdc(w.units)}</td>
                      <td className="py-2 text-on-surface-variant">{when(w.first)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          </section>
        ) : null}

        {/* ---- exclusion list ---- */}
        {view ? (
          <section id="excluded" aria-labelledby="excluded-heading">
            <h2 id="excluded-heading" className="font-headline text-xl font-extrabold tracking-tight text-on-surface">
              Exclusion list
            </h2>
            <p className="mt-1 font-body text-sm text-on-surface-variant">
              Centient&rsquo;s own team, QA, demo and test wallets. Their payouts are real ledger payments but not payouts
              to contributors, so they&rsquo;re left out of the totals above and counted here.
            </p>
            <div className="mt-3 overflow-x-auto rounded-3xl bg-surface-container-lowest">
              <table className="w-full font-body text-sm">
                <thead>
                  <tr className="text-left font-label text-[11px] uppercase tracking-[0.15em] text-outline">
                    <th className="px-4 py-3">Wallet</th>
                    <th className="px-4 py-3">Why</th>
                    <th className="px-4 py-3 text-right">Payouts</th>
                    <th className="px-4 py-3 text-right">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {view.excluded.list.map((e) => (
                    <tr key={e.wallet} className="border-t border-outline-variant/40" data-testid="excluded-row">
                      <td className="px-4 py-2.5 font-mono text-xs">
                        <a className="underline" href={`${explorer}/account/${e.wallet}`} target="_blank" rel="noreferrer">
                          {short(e.wallet)}
                        </a>
                      </td>
                      <td className="px-4 py-2.5">{e.reason}</td>
                      <td className="px-4 py-2.5 text-right tabular-nums">{e.payouts}</td>
                      <td className="px-4 py-2.5 text-right tabular-nums">{usdc(e.units)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        ) : null}

        <footer className="font-body text-xs text-on-surface-variant">
          Raw numbers: <a className="underline" href="/api/proof">/api/proof</a>. Payouts are read from Horizon; escrow
          balances from the contract through Stellar RPC.
        </footer>
      </div>
    </main>
  );
}
