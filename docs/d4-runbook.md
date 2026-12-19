# D4 runbook: payout security, Stellar RPC monitoring and on-chain proof

Month 2, Week 4 (#242). Each D4 feature has its own section here: the signer
monitor (#249), the proof-of-payment page (#262) and the co-signer rotation
drill (#265). **Stellar testnet only** (D-7).

## Signer-set monitor (#249, SOW feature 17)

### What it watches

| Account | Setting | Role |
| --- | --- | --- |
| Hot payout account | `STELLAR_PLATFORM_ACCOUNT` | `payout` |
| Cold reserve | `STELLAR_COLD_RESERVE_ACCOUNT` | `cold_reserve` |

For each one it reads the account's ledger entry through Stellar RPC
`getLedgerEntries` (the shared client in `lib/stellar/rpc.ts`, not Horizon) and
compares the master weight, the low/med/high thresholds and every other signer
and its weight with the account's **approved baseline**
(`signer_baselines` table).

### When it runs

The check is part of the wallet-health monitor (`lib/health-monitor.ts`), so it
needs no cron of its own. The `wallet-health-cron` Railway service calls
`POST /api/cron/wallet-health` once a minute (5 calls per 5-minute cron run), so
a signer change is seen within about a minute, and well inside the 5 minutes
the SOW asks for. Every status page load also runs it.

### What each status means

| Status | Means | Alert |
| --- | --- | --- |
| `ok` | The ledger matches the approved baseline exactly | none |
| `changed` | The ledger differs from the baseline: a signer added, removed or reweighted, or a threshold or the master weight changed | **PAGE** `signer-set-changed:<role>` |
| `unknown` | The check didn't get an answer: RPC timed out or failed, the RPC endpoint serves another network, the account setting is malformed or the account isn't on the ledger, or the baselines couldn't be read. Never shown as OK | WARN `signer-monitor-unknown:<role>` |
| `no_baseline` | No baseline approved yet for this account | WARN `signer-baseline-missing:<role>` |
| `unconfigured` | The account's setting is empty on this deployment | none |

Alerts go through the existing Discord channel (`DISCORD_WEBHOOK_URL`),
deduplicated per key for `HEALTH_ALERT_COOLDOWN_MS` (15 min by default), so a change that
isn't resolved pages again after the cooldown until the baseline is approved or the
change is reverted.

### Where to see it

- **Status page:** `/admin/status-health` → **Signer sets**. A card per account:
  green when it matches, red when it changed (with each difference listed), amber
  when unknown or without a baseline.
- **Public JSON:** `GET /api/health/signers`. 200 when every configured account is
  `ok`, else 503. Signers and thresholds are public on the ledger, so it exposes
  nothing secret.

### Approving a baseline (the only way it changes)

The baseline changes only through this script. It reads the live set through RPC
at that moment, so what's approved is exactly what's on the ledger. It refuses a
set where any one key, the master included, reaches the medium threshold, so a
single-signature set can never become the baseline. Each approval writes the new
baseline and a row in `signer_baseline_approvals` (who, when, a note, the
previous and the new set) in one transaction. That table is append-only: a
database trigger refuses UPDATE and DELETE.

Run it where the web service's environment is (it needs `DATABASE_URL`,
`STELLAR_NETWORK`, the two account settings and optionally `STELLAR_RPC_URL`):

```bash
# Dry run: show the live sets, the baselines and any differences
railway ssh --service web -- npm run signers:baseline

# Approve the live sets (both accounts, or one with --account payout|cold_reserve)
railway ssh --service web -- npm run signers:baseline -- --approve --by "<name>" --note "<why>"
```

**First deploy:** both accounts show `no_baseline` (WARN) until the first
approval. Approve right after the deploy, once the dry run shows the expected
2-of-3 sets (master, ops and policy, each weight 1, thresholds 2/2/2).

### When it pages

1. Open the status page and read the differences on the red card.
2. **If the change was planned** (a rotation like the F18 drill): check that the
   new signers are the ones the change ticket names, then approve the new set
   with a note naming the ticket. The card goes green on the next run.
3. **If it wasn't planned:** treat it as a compromise. Stop payouts by stopping
   the co-signer service: every payout needs its signature, so nothing more is
   sent, and pending payouts are held, not lost or refunded (the "Co-signer
   unavailable" row of [the payout failure runbook](./stellar-payout-failure-runbook.md)).
   Don't approve the new set. Restore the signers with two of the remaining keys
   ([multisig runbook](./stellar-multisig-runbook.md)), then restart the
   co-signer. The monitor keeps paging until the set matches the baseline again.

### When it says unknown

Check `GET /api/health/rpc`. A `timeout`, `network` or `http` error is the RPC
endpoint: it clears on its own, or set `STELLAR_RPC_URL` to another provider. An
`account_not_found` reason means the configured address is wrong or the account
was merged. Look at it at once. `invalid_account_setting` means the account
setting isn't a valid G… address. `rpc_wrong_network` means `STELLAR_RPC_URL`
serves a different network than `STELLAR_NETWORK`: every read checks the
endpoint's passphrase first, so an RPC on the wrong network can't report OK.
`baseline_unavailable` means the database read failed.

### Evidence

- A status page screenshot with both accounts green
- The `signer-set-changed` alert from the F18 drill (#265), with its time against
  the rotation transaction's ledger close time
