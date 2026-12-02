# Between the sprints — 4 October to 22 November 2026

What was built after Sprint 1 closed on 3 October and before Sprint 2's Day 1 on 23 November. None of it was Sprint 2 scope. It is recorded here so the code history between the two sprints is complete.

## Lantern wallet on Android and in Chrome

Contributors can sign in and set up payouts with **Lantern**, alongside Freighter/Varial.

| PR | Change |
| --- | --- |
| #185 | Sign in and set up payouts with Lantern on Android ([`29a3a90`](https://github.com/artisam-centient/centient/commit/29a3a90b5654a1bcaec9c7a7d3d7ad62cc32a39d)) |
| #193, #195 | Lantern 0.6.0's Android origin, and both Centient hosts in the asset statements (#192) |
| #198 | Let Lantern's Chrome extension frame Centient (#197) |
| #189, #191 | Cancel during the batched Freighter grace; clear the Freighter hand-off before dropping a cancelled session |

How it works: [Lantern integration](https://github.com/artisam-centient/centient/blob/develop/docs/lantern-integration.md).

## Gamification epic (#200)

An XP and tier layer written beside the payout rail. It never touches money. Promoted on 12 October (#208).

| Issue | Change | PRs | Decision |
| --- | --- | --- | --- |
| #201 | XP ledger, daily goal, streaks and rest days | #204 | [ADR-0010](https://github.com/artisam-centient/centient/blob/develop/docs/adr/0010-xp-is-never-money.md): XP is never money, and it is written beside the payout rail |
| #202 | Tier gating, holds, crowd XP, stamps and campaign crowd; submit-side tier check | #205, #210 | [ADR-0011](https://github.com/artisam-centient/centient/blob/develop/docs/adr/0011-tiers-gate-access-never-pay.md): tiers gate which tasks are open, never what they pay; a missed floor holds and never demotes |
| #203 | Event codes, the weekly board, display names, weekly quests and invites | #206, #207 | [ADR-0012](https://github.com/artisam-centient/centient/blob/develop/docs/adr/0012-weekly-board-and-event-codes.md): the board ranks careful work and shows no money; event codes give a stamp, never a place |
| — | Every review finding from the epic promotion | #209 | — |

## Platform and infrastructure

| PR | Change |
| --- | --- |
| #215 | Pin Node 22.23.4 in CI and on Railway (Railpack builder); Next.js 16.4.3 security releases (#214) |
| #220, #226 | `npm run typecheck` in the CI `build` job, including the tests under `.github` (#219) |
| #221 | Railway configuration moved to infrastructure as code: `.railway/railway.ts`, applied by plan → apply (#218) |
| #224 | Drop the Nixpacks-era build variables from `web` |
| #227 | `wallet-health` every minute; Railway cron callers for reserve refill and the weekly board (#222) |
| #228 | Drop the public Postgres TCP proxy (#217) |
| #239 | ESLint flat config and a `lint` script |

## Product surface

| PR | Change |
| --- | --- |
| #229, #232 | Task workspace: A/B flip on phones, accepted in place, a floating submit bar on desktop |
| #235 | Landing page live widgets, coin stage and camera moves |

## Releases to `main`

| PR | Released |
| --- | --- |
| #180 | The D4 release plus Lantern sign-in and payouts (6 Oct) |
| #231 | Gamification, Node 22 and Railway IaC, the task workspace (2 Nov) |
| #234, #237, #241 | The desktop submit bar, landing widgets and ESLint config (2–4 Nov) |
