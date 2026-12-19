// Check the public proof page (#262) against the ledger, independently of the
// page's own code: payout totals against a fresh Horizon read, and each escrow
// campaign's balance against the contract's balance() through Stellar RPC.
//
//   npx tsx scripts/proof-check.ts [https://centient.work]
//
// Exits non-zero on any mismatch. Needs STELLAR_NETWORK (and STELLAR_RPC_URL on
// mainnet); everything else comes from the page's /api/proof.
import { createEscrowClient, readBalance } from "@/lib/stellar/escrow";
import { horizonUrl } from "@/lib/stellar/config";

type Api = {
  payouts: {
    account: string;
    asset: { code: string; issuer: string };
    horizon: { payouts: number; units: string; wallets: number };
    shown: { payouts: number; units: string; wallets: number };
    excluded: { payouts: number; units: string; list: Array<{ wallet: string; payouts: number; units: string }> };
    complete: boolean;
    syncedAt: string;
    cursor: string | null;
  } | null;
  escrow: { campaigns: Array<{ campaign: string; name: string; contractId: string; escrowed: string | null; released: string | null }> } | null;
};

function units(amount: string): bigint {
  const [w, f = ""] = amount.split(".");
  return BigInt(w) * 10_000_000n + BigInt(f.padEnd(7, "0").slice(0, 7));
}

/** Horizon's totals up to and including paging token `upTo`: the point the page synced to. */
async function horizonTotals(account: string, code: string, issuer: string, upTo: string | null) {
  const limit = upTo === null ? null : BigInt(upTo);
  let url: string | null = `${horizonUrl()}/accounts/${account}/payments?order=asc&limit=200`;
  let count = 0;
  let total = 0n;
  const wallets = new Set<string>();
  while (url) {
    const res: Response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`Horizon ${res.status}`);
    const body = (await res.json()) as { _embedded: { records: Array<Record<string, string | boolean>> }; _links: { next: { href: string } } };
    const records = body._embedded.records;
    let done = false;
    for (const r of records) {
      if (limit !== null && BigInt(String(r.paging_token)) > limit) {
        done = true;
        break;
      }
      if (r.type !== "payment" || r.transaction_successful === false || r.from !== account) continue;
      if (r.asset_code !== code || r.asset_issuer !== issuer) continue;
      count += 1;
      total += units(String(r.amount));
      wallets.add(String(r.to));
    }
    url = !done && records.length === 200 ? body._links.next.href : null;
  }
  return { count, total, wallets: wallets.size };
}

async function main() {
  const base = (process.argv[2] ?? "https://centient.work").replace(/\/$/, "");
  const api = (await (await fetch(`${base}/api/proof`, { cache: "no-store" })).json()) as Api;
  let failed = 0;
  const check = (label: string, page: string | number, ledger: string | number) => {
    const ok = String(page) === String(ledger);
    if (!ok) failed += 1;
    console.log(`${ok ? "MATCH   " : "MISMATCH"}  ${label}: page ${page} · ledger ${ledger}`);
  };

  if (!api.payouts) throw new Error("the page has no payout data");
  const p = api.payouts;
  console.log(`payout account ${p.account}, page synced ${p.syncedAt}${p.complete ? "" : " (still catching up)"}`);
  // Payouts keep landing, so compare at the point the page synced to.
  const h = await horizonTotals(p.account, p.asset.code, p.asset.issuer, p.cursor);
  check("payouts (all, Horizon)", p.horizon.payouts, h.count);
  check("USDC units (all, Horizon)", p.horizon.units, h.total.toString());
  check("wallets (all, Horizon)", p.horizon.wallets, h.wallets);
  check("shown + excluded payouts = Horizon", p.shown.payouts + p.excluded.payouts, h.count);
  check("shown + excluded units = Horizon", (BigInt(p.shown.units) + BigInt(p.excluded.units)).toString(), h.total.toString());
  const listed = p.excluded.list.reduce((a, e) => a + BigInt(e.units), 0n);
  check("exclusion list rows add up", p.excluded.units, listed.toString());

  for (const c of api.escrow?.campaigns ?? []) {
    const client = createEscrowClient({ env: { ...process.env, ESCROW_CONTRACT_ID: c.contractId } });
    const b = await readBalance(c.campaign, client);
    check(`escrow "${c.name}" escrowed`, c.escrowed ?? "unknown", b.escrowed.toString());
    check(`escrow "${c.name}" released`, c.released ?? "unknown", b.released.toString());
  }
  console.log(failed === 0 ? "\nALL MATCH" : `\n${failed} MISMATCH(ES)`);
  if (failed) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
