# Week 4 — D4 Payout security, Stellar RPC monitoring and on-chain proof

**14–22 December 2026.** ⏳ **Not started.** Gate #270, then the release gate #267 on Day 30.

{% hint style="info" %}
This page is the plan. It is rewritten as a report when the week closes.
{% endhint %}

## Done when

A signer-set monitor guards the payout and reserve accounts through Stellar RPC, a co-signer key rotation drill completes with two signatures, the public proof-of-payment page is live, #270 has the evidence, and #267 releases Sprint 2 on Tuesday 22 December.

## Planned issues

| Issue | Feature | Hours | Planned | Blocked by | Status |
| --- | --- | ---: | --- | --- | --- |
| #249 | **Signer-set monitor through Stellar RPC.** Checks every 5 minutes against an approved baseline and shows on the status page | 6 | Mon 14 Dec | — | 🟢 Ready |
| #262 | **Public proof-of-payment page.** Totals match Horizon and escrow balances match the contract. Live balances are the second item in the cut order | 6 | Tue 15 – Wed 16 Dec | — | 🟢 Ready |
| #265 | **Co-signer key rotation rehearsal.** The monitor must alert within 5 minutes of the signer change | 8 | Thu 17 Dec | #249 | ⏳ Waiting |
| #270 | **Gate:** promote, D4 runbook, drill evidence | — | Fri 18 – Sat 19 Dec | all of the above | ⏳ Waiting |
| #267 | **Release gate:** freeze one SHA, regression, CI green, re-run the Week 2 escrow journey, evidence index | — | Mon 21 – Tue 22 Dec | every other Sprint 2 issue | ⏳ Waiting |

## Metrics this week settles

| Metric | Target |
| --- | --- |
| Signer change detected by the RPC monitor in the drill | Within 5 minutes |
| Rotation drill completed with two signatures | 1 |
| Proof page against Horizon, escrow balances against the contract | Exact match |
| Single-signature payouts during the sprint | 0 |
| Unreconciled payouts | 0 |
| CI green on the release SHA | 100% |
| Features merged and live | 20 / 20, or the declared cut |

## Dependency outside the sprint

The open Railway secret-rotation issue (#217) rotates the same co-signer secret as #265, so it is settled first or together with it.
