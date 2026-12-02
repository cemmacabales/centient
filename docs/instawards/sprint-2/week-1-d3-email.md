# Week 1 — D3 Contributor email notifications

**23–29 November 2026.** ✅ **Done Thursday 26 November**, two days before the gate date. Gate #268 closed at staging and centient.work [`1ccbd7f`](https://github.com/artisam-centient/centient/commit/1ccbd7f08add0e4599c1502c6f391eb529a79646).

## Summary

Contributors can now opt in to email. They add an address, confirm it from a verification link, and choose which notices they want. Centient emails them when new funded work opens and once about a task they started and did not finish. Every email has a one-click unsubscribe that works while signed out, and every link opens the right task or campaign after wallet sign-in.

Two pieces of groundwork for Week 2 also landed: the merge gate (#243) and the Soroban and Stellar RPC workspace (#244).

## What shipped

| Issue | Feature | PR | Live |
| --- | --- | --- | --- |
| #243 | **CI gate.** A local run of `ci.yml` as the fallback merge gate; GitHub Actions returned as the gate on 23 Nov | #273 | 23 Nov |
| #248 | **Email opt-in, verification, preferences and unsubscribe.** Address verified by a one-time link; per-notice preferences; signed-out one-click unsubscribe | #274, link-redirect hotfix #278 | 23 Nov ([`6761a7f`](https://github.com/artisam-centient/centient/commit/6761a7f72ff40014377fa56ca62578f1ed29253e), [`d36f663`](https://github.com/artisam-centient/centient/commit/d36f663cbfd7fa17dbce2da8f793bf9632db194e)) |
| #260 | **Send queue, send log and ADR-0013.** One idempotent table is both queue and log; daily and monthly budgets; quiet hours; per-person cap; `email-queue-cron` every 10 minutes | #275 | 23 Nov |
| #261 | **Deep links.** A notice links to `?open=campaign:<id>` or a task id. Links carry ids only, never an address or token | #280 | 23 Nov ([`102f2dc`](https://github.com/artisam-centient/centient/commit/102f2dc013ecb04dd430bb929948515dce03f0e0)) |
| #244 | **Soroban and Stellar RPC groundwork.** Rust workspace on `soroban-sdk` 29.0.1, `cargo test` in the CI `build` job, a shared RPC client, `/api/health/rpc` | #282, RPC abort fix #285 | 24 Nov ([`43cf295`](https://github.com/artisam-centient/centient/commit/43cf2951fce7c16960039d4a970e49fe7df1483f)) |
| — | **Email provider moved to Zender.** Resend refused sends on 25 Nov; the last call now goes to Zender (Postmark) with the send-log row id as the idempotency key | #288 | 25 Nov ([`1ccbd7f`](https://github.com/artisam-centient/centient/commit/1ccbd7f08add0e4599c1502c6f391eb529a79646)) |

How the queue, the budgets and the provider fit together is on the [contributor email architecture](../architecture/contributor-email.md) page.

## How it was verified

The gate ran two journeys on centient.work with a dedicated test account and an admin CSV upload on testnet.

1. **New-work notice.** Verify an address → turn notices on → an admin publishes tasks to a funded campaign → the `funded_work_available` event queues the notice → quiet hours hold it to 08:00 Manila → it is sent → its link, opened while signed out, goes through wallet sign-in to the task.
2. **Reminder and unsubscribe.** One reminder for an unfinished task → one-click unsubscribe while signed out → a second publish sends nothing more. The second job's row is logged `skipped`.

Other checks:

* **Delivery.** The first Zender send passed SPF, DKIM and DMARC.
* **Duplicates.** The send log holds 0 duplicate rows per person, kind and event. The unique `dedupeKey` makes duplicates impossible by construction.
* **Daily limit.** The verification reserve and the daily and monthly budgets are proven by the #260 test suite.
* **Timing.** The reminder's 24-hour wait was shortened for the gate by backdating one test row, which is disclosed on #268.

## Decisions taken

| Decision | Recorded in |
| --- | --- |
| One table is both queue and send log, keyed `<userId>:<kind>:<eventKey>` | ADR-0013 |
| Quiet hours 21:00–08:00 Asia/Manila defer a notice; they never drop it | ADR-0013 |
| At most one new-work notice per person per Manila day; one reminder per task, ever | ADR-0013 |
| A send with no answer from the provider becomes `unknown` and is never retried | ADR-0013 |
| The provider is **Zender**, sending from `centient@artisam.xyz` | ADR-0013 amendment, 25 Nov |
| The Gmail `List-Unsubscribe` header is deferred, because Zender's API takes no custom headers. Every email still has its own one-click unsubscribe | ADR-0013 amendment |
| The funded-work notice fires on an admin publish in Week 1 and on a tranche release from Week 2, with no change to the queue | ADR-0013, #253 |

## Carried forward

* Week 2's tranche release emits the same `funded_work_available` event (`source: tranche_release`). Done in #253.
* The `List-Unsubscribe` header comes back when Zender can carry an application's own unsubscribe URL.
