# Sprint 2 overview and roadmap

Development status of Centient's second 30-day build sprint. It records what has shipped, what is next, and where each piece of work is recorded. It is development documentation only.

*Last updated Wednesday 2 December 2026 (Day 10). Live build: staging and centient.work at [`588261b`](https://github.com/artisam-centient/centient/commit/588261b9b7710efba67035f06968e43d8a2b85d3).*

| | |
| --- | --- |
| **Window** | Day 1 = Monday 23 November 2026 → Day 30 = Tuesday 22 December 2026 (Asia/Manila) |
| **Shape** | **One deliverable per week**, in the order W1 D3 → W2 D1 → W3 D2 → W4 D4, then a release gate on Day 30 |
| **Scope** | 4 deliverables, 20 features, 200 development hours: development 150 (including an 8 h contingency), testing 37, docs 13 |
| **Network** | **Testnet only** (D-7). Nothing in Sprint 2 touches mainnet |
| **Live app** | [centient.work](https://centient.work), deployed from `staging`. Each week's promotion is checked on [beta.centient.work](https://beta.centient.work) first |
| **Tracking** | One roadmap epic (#242), with one sub-issue per feature (#243–#270) and a gate issue per week |

## Progress

| Week | Dates | Deliverable | Issues | Gate | Done | State |
| --- | --- | --- | --- | --- | ---: | --- |
| [**W1**](week-1-d3-email.md) | 23–29 Nov | **D3** Contributor email notifications | #248, #260, #261 · prep #243, #244 | #268 | 6 / 6 | ✅ Done Thursday 26 Nov |
| [**W2**](week-2-d1-escrow.md) | 30 Nov – 6 Dec | **D1** Testnet partner campaign escrow pilot | #245–#247, #250–#255, #263 | #266 | 11 / 11 | ✅ Done Wednesday 2 Dec, four days early |
| [**W3**](week-3-d2-dataset.md) | 7–13 Dec | **D2** Dataset export and on-chain provenance pilot | #256–#259, #264 | #269 | 0 / 6 | ⏳ Not started |
| [**W4**](week-4-d4-security.md) | 14–22 Dec | **D4** Payout security, Stellar RPC monitoring and on-chain proof | #249, #262, #265 | #270, then release #267 | 0 / 5 | ⏳ Not started |
| **Total** | | | 28 issues | | **17 / 28** | |

**Why this order.** Email went first so opt-in was live early in Week 1. The escrow went second because D2 (export anchoring) and D4 (proof page) both read from it.

## Stellar standards now live

The sprint introduces five Stellar standards. All five went live with the Week 2 promotion on 30 November ([`cf4a3d2`](https://github.com/artisam-centient/centient/commit/cf4a3d20f73b7faf88b8cb55f616b8fafa458964)).

| Standard | Where it is used | Issue |
| --- | --- | --- |
| **Soroban** | The campaign escrow contract | #246 |
| **USDC Stellar Asset Contract** | The token the escrow holds and pays out | #247 |
| **Stellar RPC** | The escrow event indexer, contract reads and the shared RPC client | #244, #252 |
| **SEP-1** (`stellar.toml`) | [centient.work/.well-known/stellar.toml](https://centient.work/.well-known/stellar.toml) | #245 |
| **SEP-10** | Partner sign-in by signed challenge | #245 |

## Technical success metrics so far

The sprint's success metrics that are settled to date. The rest are filled in by Weeks 3 and 4 and the release gate.

| Metric | Target | Status |
| --- | --- | --- |
| New Stellar standards live: Soroban, USDC SAC, Stellar RPC, SEP-1, SEP-10 | 5 / 5 | ✅ 5 / 5 |
| Escrow events credited more than once | 0 (replay test) | ✅ 0 |
| Releases above a campaign's escrow balance accepted | 0 | ✅ 0. The contract refuses (`AboveBalance`) and the co-signer pre-checks |
| Payouts above a campaign's released tranches | 0 | ✅ 0. Enforced by the co-signer's released-tranche rule |
| Privileged contract calls that succeed with one signature | 0 | ✅ 0 (#250) |
| Releases above the cap, more than one a day, or under 24 h accepted | 0 | ✅ 0 (#250) |
| Funder reclaims with no Centient key | Tested on testnet | ✅ [`bf767c37…`](https://stellar.expert/explorer/testnet/tx/bf767c3793007a6a9c43f411ba603878ef4dd09b9de013e0d9ea01601810a3f7), [`cad9ed1a…`](https://stellar.expert/explorer/testnet/tx/cad9ed1a665fd857e1b6c8093b8300756c060818211600578a0d96c1e2673938) |
| Partner routes that answer without a SEP-10 session | 0 | 🟡 0 so far. A sweep test covers every partner route; #256 adds more |
| Duplicate email sends per person per event | 0 | ✅ 0. Unique by construction (ADR-0013) |
| Days above the daily email limit | 0 | ✅ 0 |
| Paid judgments in an export carrying their payout tx hash | 100% | ⏳ Week 3 (#257) |
| Exports anchored on-chain that verify | 100% | ⏳ Week 3 (#258, #264) |
| Signer change detected by the RPC monitor in the drill | Within 5 min | ⏳ Week 4 (#249, #265) |
| Rotation drill completed with two signatures | 1 | ⏳ Week 4 (#265) |
| Proof page against Horizon, escrow balances against the contract | Exact match | ⏳ Week 4 (#262) |
| Single-signature payouts during the sprint | 0 | ⏳ Release gate (#267) |
| Unreconciled payouts | 0 | ⏳ Release gate (#267) |
| CI green on the release SHA | 100% | ⏳ Release gate (#267) |
| Features merged and live | 20 / 20, or the declared cut | ⏳ Release gate (#267) |

## Cut order and contingency

**Contingency used: 0 of 8 h.**

Past the contingency, scope is cut in this order, declared in advance:

1. ✂️ **The SEP-7 link and QR code.** **Cut on 30 November.** Partner funding goes through Varial only (#254).
2. Live escrow balances on the proof page (#262, about 2 h). Week 4.
3. The quality report's agreement metric (#259, about 2 h). Week 3.

**Never cut:** the escrow, SEP-10, Varial funding, the partner dashboard, the indexer, the export anchor and the upkeep job.

## Out of scope

* Mainnet launch or any mainnet payout, and moving the policy key to an outside party
* A third-party audit
* Partner self-serve upload and a results API
* PWA, web push and native apps
* Tokens or points that convert to cash
* Infrastructure or subscription spend
* Sprint 1 fixes, which are unbilled maintenance

## Where to read more

* [Campaign escrow architecture](../architecture/campaign-escrow.md) and [contributor email architecture](../architecture/contributor-email.md)
* [Decisions](../reference/decisions.md): ADR-0013 and ADR-0014, and the Sprint 2 rulings
* [Runbooks](../reference/runbooks.md): the escrow runbook and the contract README
* [Sprint 2 changelog](changelog.md): every PR merged since Day 1
