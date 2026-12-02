# Week 2 — D1 Testnet partner campaign escrow pilot

**30 November – 6 December 2026.** ✅ **Done Wednesday 2 December**, four days early. Gate #266 closed at staging and centient.work [`588261b`](https://github.com/artisam-centient/centient/commit/588261b9b7710efba67035f06968e43d8a2b85d3).

## Summary

A partner's campaign budget no longer has to be a number an admin types in. A partner signs in with **SEP-10**, creates a campaign, and funds it in USDC through **Varial** into a **Soroban escrow contract**. The contract decides what can leave and where it goes:

* A **release** needs the payout account's two signatures to queue. It waits 24 hours, then goes only to the payout account, which pays contributors.
* A **refund** needs the same two signatures and goes only to the recorded funder.
* A **reclaim** needs only the funder, at any time. No Centient key can block it.

Contributors on an escrow-funded campaign are paid only out of tranches the escrow has already released. The policy co-signer enforces that with a new rule.

## What shipped

| Issue | Feature | PR | Merged |
| --- | --- | --- | --- |
| #246 | **Soroban escrow contract and ADR-0014.** One immutable contract for every campaign; no upgrade function; deployed to testnet | #286 | 25 Nov (started early) |
| #247 | **USDC SAC wiring, deploy script and TS client.** `scripts/escrow/deploy.sh` (fresh deploy plus `--verify`), a generated client in `lib/stellar/escrow`, `ESCROW_CONTRACT_ID`, `/api/health/escrow` | #290 | 30 Nov |
| #250 | **Authorization-path test suite, the funding gate.** 13 Rust tests under strict per-call auth, plus a testnet run against a throwaway 2-of-3 admin: one signature refused, two accepted, 28/28 | #291 | 30 Nov |
| #252 | **Stellar RPC event indexer.** `escrow_events` keyed by the RPC event id, so a replay credits nothing; gap alert; lag at `/api/health/escrow-indexer`; `escrow-index-cron` every 5 minutes | #293 | 30 Nov |
| #245 | **SEP-10 partner sign-in and `stellar.toml`.** Challenge and token at `/api/partner/auth`; every partner route returns 401 without a session (sweep test); startup refuses SEP-10 or SEP-7 keys that are payout or reserve signers | #292 | 30 Nov |
| #251 | **Minimal partner campaign dashboard.** `partner_campaigns` keyed by the escrow campaign id. Amounts are read from the contract on each load, never stored | #294 | 30 Nov |
| #254 | **Fund with Varial.** Wallet checks → `fund` built by the server → Varial signs → exact-call submit → credited once by the indexer. Behind `ESCROW_PARTNER_FUNDING`. A fund whose reply was lost keeps its hash as pending (#297). **SEP-7 cut** | #295, #297 | 30 Nov |
| #253 | **Tranche release and the co-signer budget rule.** The co-signer's new `escrow` stage reads the campaign through RPC before it signs `queue_release`. New payout refusal: `above_released_tranches` | #298, #300, #301 | 1 Dec |
| #255 | **Admin refund from escrow.** Ops key plus co-signer; the co-signer checks the funder against the recorded partner | #298 | 1 Dec |
| #263 | **Contract upkeep.** Hourly `escrow-upkeep-cron` with a fee-only key: executes due tranches, extends TTLs under 20 days back to 30, restores archived entries first, and pages on indexer lag | #298 | 1 Dec |
| #266 | **Gate:** end-to-end run, escrow runbook and contract README | #298 | 2 Dec |

**Promotions.** #296 → [`cf4a3d2`](https://github.com/artisam-centient/centient/commit/cf4a3d20f73b7faf88b8cb55f616b8fafa458964) on 30 Nov, then #299 → [`588261b`](https://github.com/artisam-centient/centient/commit/588261b9b7710efba67035f06968e43d8a2b85d3) on 1 Dec. Each was applied with `railway config apply` (new env and cron services, 0 destroys) and followed by a fresh `web` and co-signer deploy.

The contract, the roles and the money paths are on the [campaign escrow architecture](../architecture/campaign-escrow.md) page.

## End-to-end run on centient.work

Run at `588261b` with a throwaway partner test wallet. Every step is a testnet transaction.

| # | Step | Evidence |
| --- | --- | --- |
| 1 | SEP-10 sign-in | Token issued. The live SEP-10 check passed 11/11 (#245) |
| 2 | Create the pilot campaign (budget 2 USDC, tranche cap 1 USDC) | 201 |
| 3 | Fund 2 USDC | [`de55f2aa…`](https://stellar.expert/explorer/testnet/tx/de55f2aa1079b1513c85c3df321d532d0aa4e1e96f081a06d08fdae10bb0363a), credited once by the indexer |
| 4 | Queue a 1 USDC tranche (ops key, then the policy co-signer after its RPC read) | [`3698150f…`](https://stellar.expert/explorer/testnet/tx/3698150f6ec223ce7d3a4f74a065bbf9c8478ee12ec7bc387680ae097899994c), Tuesday 1 Dec 04:06 UTC |
| 5 | Execute after 24 h, by `escrow-upkeep-cron` | [`1840e16b…`](https://stellar.expert/explorer/testnet/tx/1840e16b4e30550d87d062471c77c01311232634e111efdf9207c6898b71f78c), Wednesday 2 Dec 04:08 UTC. 1 USDC to the payout account, and the linked campaign credited once |
| 6 | Three 0.1 USDC test payouts from the released tranche, under the co-signer's released-tranche rule | [`e7b7b619…`](https://stellar.expert/explorer/testnet/tx/e7b7b61944050d27961cc33d62e0060b8a80e6e9032957f3c6787f787d222c4a), [`99b37d80…`](https://stellar.expert/explorer/testnet/tx/99b37d8015609c8b8326729bbbf18eb397531ff63ad04c1c93902e6ac065e40d), [`bfba2ea6…`](https://stellar.expert/explorer/testnet/tx/bfba2ea67127f90d0816ad3407943161eea252b2cc0263c93afe2550ee837cc9) |
| 7 | Reclaim the unreleased 1 USDC, signed by the funder alone | [`5c58c593…`](https://stellar.expert/explorer/testnet/tx/5c58c593f6c90e2519aeaf805aa34f077cdbd607133cd0042cbc13ce59109f61). The dashboard shows the campaign closed: 1 released, 1 returned |
| + | Admin refund path, on a second campaign | [`df54edd0…`](https://stellar.expert/explorer/testnet/tx/df54edd070bf5c3d3e068c497ea56d58f588034490efd50d4a2a8db0ef507681), to the recorded funder (#255) |
| + | TTL extension by the upkeep job | [`d7bd0caa…`](https://stellar.expert/explorer/testnet/tx/d7bd0caa40fa676117cbaee8320b06cc7599c457123d243f355c377d311df29d) (#263) |

A replayed event credits nothing. This was checked live on #252, and `tranche-release-db.test.ts` covers the release credit. Funding through a real Varial wallet on centient.work was also screen-recorded for the gate.

## Defects found and fixed

| Found | Fix |
| --- | --- |
| A fund's hash could be lost if Stellar RPC's reply never arrived | #297: the hash is kept and shown as pending until the indexer sees it |
| A tranche's credit could land on the wrong campaign, and a `202` read as confirmed | #300: the credit stays with its campaign, and a `202` shows as unconfirmed |
| Linking and deleting a campaign could race past the escrow guards | #301: the link is permanent and atomic under the campaign row lock, and a linked campaign can't be deleted |
| `PLATFORM_FEE_UNITS` was missing on `web`, so answers on funded campaigns returned 500 | Set to the documented 1500000 and pinned in `.railway/railway.ts` (#304) |

## Decisions taken

| Decision | Recorded in |
| --- | --- |
| One immutable contract holds every campaign. Admin, token and payout destination are fixed by the constructor. No upgrade: a fix is a fresh deployment | ADR-0014 |
| Releases wait 24 h after queuing, one queued at a time, so at most one a day. The funder sets the tranche cap | ADR-0014 |
| A partner campaign is its own row; escrowed money never becomes spendable balance. Only a released tranche credits the linked task campaign | ADR-0014 addendum (#251) |
| A payout signer is never a deployer, SEP-10 key or SEP-7 key; the upkeep key is fee-only | ADR-0014, #245, #263 |
| SEP-7 is cut, the first item in the cut order. Partners fund through Varial | Roadmap, 30 Nov |
| OpenZeppelin's Stellar libraries are not used: they need `soroban-sdk` ^28 and add ownership transfer | ADR-0014, *Not chosen* |

## Carried forward

* Week 3's export anchor (#258) uses the escrow's write-once `anchor` entry point, which is already deployed.
* Week 4's proof page (#262) reads escrow balances from the contract.
* The release gate (#267) re-runs this journey on the frozen release SHA, so its tranche must be queued by Sunday 20 Dec.
