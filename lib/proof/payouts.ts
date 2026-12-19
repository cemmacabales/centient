// Payout history for the public proof page (#262), read from Horizon.
//
// Stellar RPC keeps only a recent window of history, so the full record of
// payouts comes from Horizon's payments feed for the payout account (SOW §2.3).
// Every successful USDC payment the payout account sent is a payout. The list
// is kept in memory and synced forward from its last paging token, so after the
// first read each refresh asks Horizon only for what's new.
//
// Totals are exact: amounts are integer units (7 decimals), never floats. The
// page's shown totals plus the excluded totals equal the Horizon totals, by
// construction and in a test; `scripts/proof-check.ts` checks them against an
// independent Horizon read.
import { explorerUrl, horizonUrl, stellarNetwork, usdcToUnits, type StellarNetwork } from "@/lib/stellar/config";
import { proofExclusions, type ExclusionCategory } from "@/lib/proof/exclusions";

type Env = Readonly<Record<string, string | undefined>>;

/** The fields read from one Horizon `/payments` record. */
export interface HorizonPayment {
  id: string;
  paging_token: string;
  type: string;
  created_at: string;
  transaction_hash: string;
  transaction_successful?: boolean;
  asset_type?: string;
  asset_code?: string;
  asset_issuer?: string;
  from?: string;
  to?: string;
  amount?: string;
}

export interface ProofPayout {
  id: string;
  wallet: string;
  units: bigint;
  at: string;
  tx: string;
}

export interface PayoutFilter {
  account: string;
  usdcCode: string;
  usdcIssuer: string;
}

/** Keep the successful USDC payments the payout account sent; drop the rest. */
export function toProofPayouts(records: HorizonPayment[], filter: PayoutFilter): ProofPayout[] {
  const out: ProofPayout[] = [];
  for (const r of records) {
    if (
      r.type !== "payment" ||
      r.transaction_successful === false ||
      r.from !== filter.account ||
      typeof r.to !== "string" ||
      r.asset_code !== filter.usdcCode ||
      r.asset_issuer !== filter.usdcIssuer ||
      typeof r.amount !== "string"
    ) {
      continue;
    }
    out.push({ id: r.id, wallet: r.to, units: usdcToUnits(r.amount), at: r.created_at, tx: r.transaction_hash });
  }
  return out;
}

// --- the synced history -------------------------------------------------------

const PAGE_LIMIT = 200;
const FETCH_TIMEOUT_MS = 20_000;
/** How often a visit may trigger a sync. Between syncs every visitor gets the cached list. */
const REFRESH_MS = 60_000;
/** Pages per sync, so one visit never waits on an unbounded backfill. */
const MAX_PAGES_PER_SYNC = 25;

export interface PayoutHistory {
  account: string;
  payouts: ProofPayout[];
  /** Horizon paging token of the last record read; the next sync starts after it. */
  cursor: string | null;
  syncedAt: number;
  /** False when the last sync stopped early (an error or the page budget): the list may be behind. */
  complete: boolean;
}

export type FetchPage = (url: string) => Promise<{ records: HorizonPayment[] }>;

async function fetchHorizonPage(url: string): Promise<{ records: HorizonPayment[] }> {
  const res = await fetch(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`horizon_${res.status}`);
  const body = (await res.json()) as { _embedded?: { records?: HorizonPayment[] } };
  return { records: body._embedded?.records ?? [] };
}

/**
 * Read forward from `history.cursor` and append what's new. Stops at the last
 * page, the page budget, or an error; what was read before an error is kept,
 * and `complete` says whether the list reached the end.
 */
export async function syncPayoutHistory(
  history: PayoutHistory,
  filter: PayoutFilter,
  options: { fetchPage?: FetchPage; horizon?: string; now?: number; maxPages?: number } = {},
): Promise<PayoutHistory> {
  const fetchPage = options.fetchPage ?? fetchHorizonPage;
  const base = options.horizon ?? horizonUrl();
  const maxPages = options.maxPages ?? MAX_PAGES_PER_SYNC;
  let cursor = history.cursor;
  const payouts = [...history.payouts];
  let complete = false;
  try {
    for (let page = 0; page < maxPages; page++) {
      const url =
        `${base}/accounts/${filter.account}/payments?order=asc&limit=${PAGE_LIMIT}` +
        (cursor ? `&cursor=${encodeURIComponent(cursor)}` : "");
      const { records } = await fetchPage(url);
      payouts.push(...toProofPayouts(records, filter));
      if (records.length > 0) cursor = records[records.length - 1].paging_token;
      if (records.length < PAGE_LIMIT) {
        complete = true;
        break;
      }
    }
  } catch (error) {
    console.error(
      "[proof] Horizon sync stopped",
      error instanceof Error ? error.message.replace(/https?:\/\/\S+/g, "<url>") : typeof error,
    );
  }
  return { account: filter.account, payouts, cursor, syncedAt: options.now ?? Date.now(), complete };
}

let history: PayoutHistory | null = null;
let inFlight: Promise<PayoutHistory> | null = null;

/** Test hook: forget the synced history. */
export function resetPayoutHistory(): void {
  history = null;
  inFlight = null;
}

export function payoutFilter(env: Env = process.env): PayoutFilter | null {
  const account = env.STELLAR_PLATFORM_ACCOUNT?.trim();
  const usdcIssuer = env.STELLAR_USDC_ISSUER?.trim();
  if (!account || !usdcIssuer) return null;
  return { account, usdcIssuer, usdcCode: env.STELLAR_USDC_CODE?.trim() || "USDC" };
}

/**
 * The payout account's history, synced at most once a minute. Concurrent
 * callers share one sync. Null when the payout account isn't configured.
 */
export async function loadPayoutHistory(now: number = Date.now()): Promise<PayoutHistory | null> {
  const filter = payoutFilter();
  if (!filter) return null;
  if (history && history.account !== filter.account) history = null;
  if (history && history.complete && now - history.syncedAt < REFRESH_MS) return history;
  if (inFlight) return inFlight;

  const start: PayoutHistory = history ?? { account: filter.account, payouts: [], cursor: null, syncedAt: 0, complete: false };
  const run = syncPayoutHistory(start, filter, { now }).then((next) => {
    history = next;
    return next;
  });
  inFlight = run;
  try {
    return await run;
  } finally {
    if (inFlight === run) inFlight = null;
  }
}

// --- the page's view ----------------------------------------------------------

export interface Totals {
  payouts: number;
  units: string;
  wallets: number;
}

export interface ExcludedWallet {
  wallet: string;
  category: ExclusionCategory | "own";
  reason: string;
  payouts: number;
  units: string;
}

export interface WalletRow {
  wallet: string;
  payouts: number;
  units: string;
  first: string;
  last: string;
}

export interface ProofPayoutsView {
  network: StellarNetwork;
  account: string;
  explorer: string;
  asset: { code: string; issuer: string };
  /** Every USDC payout the account sent, as Horizon has them. */
  horizon: Totals;
  /** What the page lists: Horizon minus the exclusion list. */
  shown: Totals;
  excluded: Totals & { list: ExcludedWallet[] };
  /** Shown payouts, newest first. */
  payouts: ProofPayout[];
  /** Shown wallets, by total paid. */
  wallets: WalletRow[];
  syncedAt: string;
  /** Horizon paging token of the last record read: the page's totals cover the feed up to here. */
  cursor: string | null;
  complete: boolean;
}

function totals(list: ProofPayout[]): Totals {
  let units = 0n;
  const wallets = new Set<string>();
  for (const p of list) {
    units += p.units;
    wallets.add(p.wallet);
  }
  return { payouts: list.length, units: units.toString(), wallets: wallets.size };
}

/** Split a history into what the page shows and what the exclusion list keeps off. */
export function buildProofView(h: PayoutHistory, filter: PayoutFilter, env: Env = process.env): ProofPayoutsView {
  const exclusions = new Map(proofExclusions(env).map((e) => [e.wallet, e]));
  const cold = env.STELLAR_COLD_RESERVE_ACCOUNT?.trim();
  if (cold && !exclusions.has(cold)) {
    exclusions.set(cold, { wallet: cold, category: "team", reason: "Centient cold reserve" });
  }

  const shown: ProofPayout[] = [];
  const excluded: ProofPayout[] = [];
  for (const p of h.payouts) (exclusions.has(p.wallet) ? excluded : shown).push(p);

  const byExcluded = new Map<string, { payouts: number; units: bigint }>();
  for (const p of excluded) {
    const row = byExcluded.get(p.wallet) ?? { payouts: 0, units: 0n };
    row.payouts += 1;
    row.units += p.units;
    byExcluded.set(p.wallet, row);
  }
  const excludedWallets: ExcludedWallet[] = [...exclusions.values()].map((e) => ({
    wallet: e.wallet,
    category: e.category,
    reason: e.reason,
    payouts: byExcluded.get(e.wallet)?.payouts ?? 0,
    units: (byExcluded.get(e.wallet)?.units ?? 0n).toString(),
  }));

  const byWallet = new Map<string, { payouts: number; units: bigint; first: string; last: string }>();
  for (const p of shown) {
    const row = byWallet.get(p.wallet);
    if (!row) byWallet.set(p.wallet, { payouts: 1, units: p.units, first: p.at, last: p.at });
    else {
      row.payouts += 1;
      row.units += p.units;
      if (p.at < row.first) row.first = p.at;
      if (p.at > row.last) row.last = p.at;
    }
  }
  const wallets = [...byWallet.entries()]
    .map(([wallet, r]) => ({ wallet, payouts: r.payouts, units: r.units, first: r.first, last: r.last }))
    .sort((a, b) => (a.units === b.units ? a.wallet.localeCompare(b.wallet) : a.units > b.units ? -1 : 1))
    .map((r) => ({ ...r, units: r.units.toString() }));

  return {
    network: stellarNetwork(),
    account: h.account,
    explorer: explorerUrl(),
    asset: { code: filter.usdcCode, issuer: filter.usdcIssuer },
    horizon: totals(h.payouts),
    shown: totals(shown),
    excluded: { ...totals(excluded), list: excludedWallets },
    payouts: [...shown].reverse(),
    wallets,
    syncedAt: new Date(h.syncedAt).toISOString(),
    cursor: h.cursor,
    complete: h.complete,
  };
}
