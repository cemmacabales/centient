# Public proof-of-payment page (#262, SOW feature 19)

`/proof` on centient.work is a public page anyone can check against the
ledger. It replaces the hand-built real-users proof sheet. **Stellar testnet
only** (D-7). This is the proof page's section of the D4 runbook; #270 links it
from `docs/d4-runbook.md`.

## What it shows

| Part | Source | Read |
| --- | --- | --- |
| Paid to contributors, payouts, wallets paid | Horizon `GET /accounts/{payout account}/payments` | every successful USDC payment the payout account sent, minus the exclusion list |
| Reconciliation line | the same Horizon read | Horizon's total payouts and USDC, and how much of it the exclusion list holds back |
| Campaign escrow | the escrow contract, through Stellar RPC | `campaign()` and `balance()` for every partner campaign (`partner_campaigns`) that was ever funded |
| Payouts | Horizon | each payout: time, wallet, amount, tx hash, stellar.expert links; 50 per page, newest first |
| Paid wallets | Horizon | each wallet's payout count, total and first payout |
| Exclusion list | `lib/proof/exclusions.ts` | each excluded wallet, why, and what it was paid |

`GET /api/proof` serves the same numbers as JSON (`?payouts=all` adds every
listed payout).

Amounts are integer units (7 decimals) end to end, so totals are exact. The
page's totals plus the excluded totals equal Horizon's, by construction and in a
test (`lib/proof/__tests__/payouts.test.ts`).

## How the payout history is read

Stellar RPC keeps only a recent window of history, so the full record comes
from Horizon. The web process keeps the payout list in memory and syncs it
forward from the last paging token at most once a minute, so after the first
read each refresh only asks for what's new. The first read after a deploy reads
the whole feed (about 7 Horizon pages for 1,220 payments, 20–30 s on the
public testnet Horizon). Until it finishes, the page shows its loading state.
A sync that stops early (a Horizon error or the 25-page budget) keeps what it
read, and the page says it's still catching up.

## The exclusion list

`lib/proof/exclusions.ts` is the published list. It starts from the real-users
proof sheet's Excluded tab (owner's rulings, 20 Oct 2026) and adds wallets
found since:

| Category | Wallets |
| --- | --- |
| QA fixture or tester | GCCPP4…BUAFE, GCKXYK…DD2S, GC5R6U…ZBAK |
| Demo | GDVE56…2WBR (D4 demo video), GAGBYM…QBIN (Showcase rehearsal) |
| Team | GDRCMB…DGPS, GBIUGO…IYCZ (Week 2 escrow recording) |
| Test | GB42MA…PEMN, GD73KR…VD66, GDEJAK…WR5A (Week 2 escrow pilot's throwaway contributors) |
| Other | GDGDRE…QZPH (a tester's second wallet) |

The cold reserve (`STELLAR_COLD_RESERVE_ACCOUNT`) is always left off as
Centient's own account. The sheet's two never-paid fixtures (GB3TIUWG…,
GADTDF3Z…) aren't listed: they have no payouts to exclude.

To add a wallet, add it to `PROOF_EXCLUSIONS` with a category and a reason, in
a reviewed PR. For a quick fix before the next deploy, set
`PROOF_EXCLUDED_WALLETS` on web (comma-separated G… addresses); those show as
"Excluded by deployment setting". Reasons are public: never a person's name.

## Checking it against the ledger

```bash
STELLAR_NETWORK=testnet npx tsx scripts/proof-check.ts https://centient.work
```

The script doesn't use the page's code. It reads Horizon itself, up to the paging
token the page last synced to (payouts keep landing, so it compares at the same
point), and compares payouts, USDC units and wallets. It checks that shown plus
excluded equals Horizon, and that the exclusion rows add up. It then calls each
escrow campaign's `balance()` through RPC and compares escrowed and released. It
exits non-zero on any mismatch.

Run against a local preview with the deployment's accounts on 2026-12-14:

```text
payout account GCP34RITQIVSLHS5T4XZRENIBUS3T7FHL3VSR24GK7HPMHGAAKWK4BUO, page synced 2026-12-14T03:23:52.640Z
MATCH     payouts (all, Horizon): page 1220 · ledger 1220
MATCH     USDC units (all, Horizon): page 4182300000 · ledger 4182300000
MATCH     wallets (all, Horizon): page 261 · ledger 261
MATCH     shown + excluded payouts = Horizon: page 1220 · ledger 1220
MATCH     shown + excluded units = Horizon: page 4182300000 · ledger 4182300000
MATCH     exclusion list rows add up: page 408000000 · ledger 408000000

ALL MATCH
```

## When something looks wrong

- **"couldn't be read from Horizon"**: Horizon is down or slow. The page
  retries on the next visit. `STELLAR_HORIZON_URL` can point at another Horizon.
- **"still catching up with Horizon"**: the last sync stopped early. Reload in a
  minute; each visit continues from where the last one stopped.
- **An escrow row says "couldn't read"**: RPC failed for that campaign. Its
  amounts show as "—" and the total is withheld, never shown as 0.
  `GET /api/health/rpc` says whether RPC is reachable.
- **A team wallet shows as a contributor**: add it to the exclusion list (above).
