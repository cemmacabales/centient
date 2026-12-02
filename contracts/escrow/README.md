# Campaign escrow (Soroban)

A partner's campaign budget, held in USDC on Stellar **testnet** until it is
released to pay contributors. Source: [`src/lib.rs`](src/lib.rs). Design and key
custody: [ADR-0014](../../docs/adr/0014-campaign-escrow-and-key-custody.md).
Operating it: [docs/escrow-runbook.md](../../docs/escrow-runbook.md).

| | |
|---|---|
| Live deployment | `CDR5R7WRYSOTL5SWFL66L3N5ZRKODU6K3NFRX4V4TNCXPTFDNLDNIXUU` ([stellar.expert](https://stellar.expert/explorer/testnet/contract/CDR5R7WRYSOTL5SWFL66L3N5ZRKODU6K3NFRX4V4TNCXPTFDNLDNIXUU)) |
| Token | USDC Stellar Asset Contract `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |
| Admin and payout destination | the 2-of-3 payout account `GCP34RITQIVSLHS5T4XZRENIBUS3T7FHL3VSR24GK7HPMHGAAKWK4BUO` |
| Upgrade | none. A fix is a fresh deployment; the old one stays refundable and reclaimable |

## How money moves

```
partner wallet ──fund──▶ escrow ──queue_release (2 sigs) … 24 h … execute_release──▶ payout account ──▶ contributors
                           │
                           ├──refund (2 sigs)──▶ the recorded funder
                           └──reclaim (funder alone)──▶ the recorded funder
```

- **fund(campaign, funder, amount, tranche_cap)**: the funder signs. The first
  call creates the campaign and records the funder; later calls must come from
  the same funder. It also sets the largest tranche the payout account may queue.
- **queue_release(campaign, amount)**: the payout account's two signatures (the
  ops key and the policy co-signer, which reads the campaign through RPC first).
  At most the funder's cap, at most what the campaign holds, one queued at a time.
- **execute_release(campaign)**: anyone, 24 h after queueing. Pays the payout
  account, the only destination there is. Centient's upkeep job calls it.
- **refund(campaign)**: the payout account's two signatures. Returns the
  unreleased balance to the funder and closes the campaign.
- **reclaim(campaign)**: the funder alone, any time, no Centient key. Returns the
  unreleased balance, cancels a queued tranche and closes the campaign.
- **anchor(campaign, export, root)**: the payout account's two signatures.
  Stores an export's Merkle root, write-once.
- Reads: `balance`, `campaign`, `anchored`, `config`.

Every write emits an event (`funded`, `release_queued`, `released`, `refunded`,
`reclaimed`, `anchored`; topics `[name, campaign]`) that Centient's indexer
records exactly once, and extends the TTL of what it touches. Errors are
`Error(Contract, #n)`, listed in `src/lib.rs` (`AboveTrancheCap` = 6,
`AboveBalance` = 7, `ReleasePending` = 8, `StillLocked` = 10, …).

## Build, test, deploy

```bash
npm run contracts:test        # unit tests, incl. test_auth.rs: every entry point under strict auth
npm run contracts:build       # wasm via stellar contract build
npm run contracts:bindings    # regenerate lib/stellar/escrow/client.generated.ts
npm run escrow:auth-paths     # testnet: 2-of-3 threshold, one signature refused, two accepted
scripts/escrow/deploy.sh      # a fresh deployment (see the runbook)
```

Rust needs the `wasm32v1-none` target and the Stellar CLI. On macOS with
Homebrew rustup: `PATH="$(brew --prefix rustup)/bin:$PATH"`.

## Where the app talks to it

| | |
|---|---|
| `lib/stellar/escrow/index.ts` | contract id, client, reads, simulate → sign → send |
| `lib/stellar/escrow/wallet-call.ts` | partner calls signed in Varial (fund, reclaim) |
| `lib/stellar/escrow/admin-call.ts` | payout-account calls (queue_release, refund): ops key + co-signer |
| `lib/stellar/cosigner-escrow.ts` | what the co-signer checks before signing those, and the released-tranche payout rule |
| `lib/stellar/escrow/indexer.ts` | events → `escrow_events`, credits, release → campaign balance + new-work notice |
| `lib/stellar/escrow/upkeep.ts` | hourly: execute due tranches, extend TTLs, indexer-lag alert |
