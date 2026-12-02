# Campaign escrow

How a partner's campaign budget is held on-chain, how it reaches contributors, and how the partner gets it back. Built in Sprint 2, Week 2. **Stellar testnet only** (D-7).

Design record: [ADR-0014](https://github.com/artisam-centient/centient/blob/develop/docs/adr/0014-campaign-escrow-and-key-custody.md). Operating it: [escrow runbook](https://github.com/artisam-centient/centient/blob/develop/docs/escrow-runbook.md). Source: [`contracts/escrow`](https://github.com/artisam-centient/centient/tree/develop/contracts/escrow).

## How money moves

```
partner wallet ──fund──▶ escrow ──queue_release (2 sigs) … 24 h … execute_release──▶ payout account ──▶ contributors
                           │
                           ├──refund (2 sigs)──▶ the recorded funder
                           └──reclaim (funder alone)──▶ the recorded funder
```

| Entry point | Who signs | Rule |
| --- | --- | --- |
| `fund(campaign, funder, amount, tranche_cap)` | The funder | The first call creates the campaign and records the funder; later calls must come from the same funder. Sets the largest tranche that may be queued |
| `queue_release(campaign, amount)` | The payout account, 2 of 3 | At most the funder's cap, at most the balance, one queued at a time |
| `execute_release(campaign)` | Anyone | Only 24 h after queuing. Pays **only** the payout account. Centient's upkeep job calls it |
| `refund(campaign)` | The payout account, 2 of 3 | Returns everything unreleased **only** to the recorded funder, and closes the campaign |
| `reclaim(campaign)` | The funder alone | At any time. Returns everything unreleased, cancels a queued tranche and closes the campaign. **No Centient key can block it** |
| `anchor(campaign, export, root)` | The payout account, 2 of 3 | Stores an export's Merkle root, write-once. Used from Week 3 (#258) |
| `balance`, `campaign`, `anchored`, `config` | — | Reads |

**The 24-hour delay is the partner's window.** A queued tranche is a public event a full day before it can move. If the partner disagrees, it reclaims, and the queued tranche is cancelled.

**Every write emits an event** (`funded`, `release_queued`, `released`, `refunded`, `reclaimed`, `anchored`, with the campaign id as a topic) and extends the TTL of the entries it touched.

## Deployment

| | |
| --- | --- |
| Live contract | [`CDR5R7WR…NIXUU`](https://stellar.expert/explorer/testnet/contract/CDR5R7WRYSOTL5SWFL66L3N5ZRKODU6K3NFRX4V4TNCXPTFDNLDNIXUU), deployed 25 Nov 2026 |
| Wasm hash | `773e91b05caf6b3e99d3a0a02aef80315dc0769c952822895c2367239f1e0e9a` |
| Token | USDC Stellar Asset Contract `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` (Circle's testnet USDC) |
| Admin and payout destination | The 2-of-3 payout account [`GCP34RIT…4BUO`](https://stellar.expert/explorer/testnet/account/GCP34RITQIVSLHS5T4XZRENIBUS3T7FHL3VSR24GK7HPMHGAAKWK4BUO) |
| Upgrade | **None.** A fix is a fresh deployment. The old one stays open for refunds and reclaims until it holds nothing |

## Key custody

| Key | Held by | What it can do in the escrow |
| --- | --- | --- |
| Payout account master | Outside the running services | One of three signers. Alone, nothing |
| Ops key | `web` | One of three signers. Alone, nothing |
| Policy co-signer | The co-signer service (ADR-0001) | One of three signers. Alone, nothing |
| Partner wallet | The partner, in Varial | `fund` and `reclaim` its own campaign. Nothing else |
| Deployer | The Stellar CLI key store, testnet only | Nothing after deploy |
| Upkeep key | `web` (`ESCROW_UPKEEP_SECRET`) | Pays fees for `execute_release` and TTL extensions. Holds no USDC; never a payout or reserve signer |

A payout signer is never a deployer, a SEP-10 key or a SEP-7 key. The startup custody check refuses to boot if one is.

## The app around the contract

| Piece | What it does | Issue |
| --- | --- | --- |
| **SEP-10 partner sign-in** | `/api/partner/auth` issues and verifies the challenge. Every partner route returns 401 without a session; a sweep test covers every route under `app/api/partner` | #245 |
| **`stellar.toml`** | Served at `/.well-known/stellar.toml` (SEP-1) | #245 |
| **Partner dashboard** | `partner_campaigns` holds the partner account, a name, and the intended budget and cap. Amounts (escrowed, queued with its earliest release, released) are read from the contract on every load | #251 |
| **Fund with Varial** | The server builds `fund` with the partner as source, Varial signs, and the server submits only that exact call. Gated by `ESCROW_PARTNER_FUNDING` | #254 |
| **Reclaim from the dashboard** | Built the same way, signed by the partner alone | #251 |
| **Event indexer** | `escrow_events` is keyed by the RPC event id, so a replay credits nothing. `escrow-index-cron` runs every 5 minutes; lag is shown at `/api/health/escrow-indexer` | #252 |
| **Admin → Escrow** | Link a partner campaign to a task campaign, queue a tranche, refund to funder | #253, #255 |
| **Co-signer `escrow` stage** | Before signing `queue_release` or `refund`, the co-signer reads the campaign through RPC: open, nothing queued, within cap and balance, funder equal to the recorded partner | #253, #255 |
| **Released-tranche rule** | A payout from an escrow-funded campaign is refused with `above_released_tranches` if it would go past what the escrow has released | #253 |
| **Upkeep** | `escrow-upkeep-cron`, hourly at minute 7: index, execute due tranches, index again, extend any TTL under 20 days to 30 (restoring archived entries first), and page on indexer lag | #263 |

## How escrowed money becomes spendable

Escrowed money is never a spendable balance in Centient. A partner campaign is linked once, permanently, to a task campaign. When the indexer records a `released` event, it does three things in one transaction:

1. records the event once;
2. credits the linked task campaign's balance with a `DEPOSIT` noted with the tx hash;
3. queues the `funded_work_available` email notice (`source: tranche_release`, keyed on the tx hash).

So contributors can be paid only out of money that has actually left the escrow. The budget a partner types is a plan, not a balance.

## Tests

* **Unit tests, strict auth.** `contracts/escrow/src/test_auth.rs` runs every entry point with no `mock_all_auths`. It also covers the cap, balance, one-a-day and 24 h limits, a constructor that can't run again, settings nothing can change, no upgrade path, and TTL extension on every write. It runs in CI with `cargo test`.
* **Testnet threshold run.** `npm run escrow:auth-paths` deploys a fresh escrow for a throwaway 2-of-3 admin. It checks that `queue_release`, `refund` and `anchor` are refused with one signature and accepted with two, and that `reclaim` needs only the funder.
* **Replay.** A replayed event credits 0, both on testnet (#252) and in `tranche-release-db.test.ts`.
