# Sprint 2 changelog

Every pull request merged since Sprint 2's Day 1 (23 November 2026), generated from GitHub. Dates are Asia/Manila. Commit links open the merge commit on the public mirror; PR and issue numbers refer to the private development repository.

| Target | Meaning |
| --- | --- |
| `develop` | Integration. Every implementation PR lands here |
| `staging` | Promotion. What [beta.centient.work](https://beta.centient.work) serves, and what `web` deploys to [centient.work](https://centient.work) |
| `main` | Released deliverables |

## Week 1 — D3 Contributor email notifications

| Date (Manila) | Change | Issues | PR | Into | Commit |
| --- | --- | --- | --- | --- | --- |
| 11-23 09:05 | chore(deps): bump next 16.4.3 → 16.4.6 (#271) | #271 | #272 | `develop` | [`498a104`](https://github.com/artisam-centient/centient/commit/498a10494e97c9dbb92c191557af130ce457cc3a) |
| 11-23 09:32 | chore(ci): local run of ci.yml as the Month 2 merge gate (#243) | — | #273 | `develop` | [`8e5ab28`](https://github.com/artisam-centient/centient/commit/8e5ab28a3560107907da2b8b1b8461e3a15ceb7b) |
| 11-23 09:41 | feat(email): contributor email opt-in, verification, preferences, unsubscribe (#248) | #248 | #274 | `develop` | [`e240517`](https://github.com/artisam-centient/centient/commit/e240517346e0ffe055a334390a8f4b57a018c804) |
| 11-23 10:24 | feat(email): idempotent send queue, send log and notifications ADR (#260) | #260 | #275 | `develop` | [`4e4a7e0`](https://github.com/artisam-centient/centient/commit/4e4a7e086d10bee70fd6fae1d6d03acb067a507f) |
| 11-23 10:35 | Promote develop to staging: Month 2 W1, email opt-in + send queue, Next 16.4.6, CI gate | — | #277 | `staging` | [`6761a7f`](https://github.com/artisam-centient/centient/commit/6761a7f72ff40014377fa56ca62578f1ed29253e) |
| 11-23 10:48 | fix(email): emailed links redirect to localhost:8080 on centient.work | — | #278 | `develop` | [`59a9f96`](https://github.com/artisam-centient/centient/commit/59a9f9650167014059442efa46c0ff7d766bc32e) |
| 11-23 10:56 | Promote develop to staging: hotfix emailed-link redirect (#278) | — | #279 | `staging` | [`d36f663`](https://github.com/artisam-centient/centient/commit/d36f663cbfd7fa17dbce2da8f793bf9632db194e) |
| 11-23 11:20 | feat(email): deep links from notices open the right task or campaign (#261) | #261 | #280 | `develop` | [`b1e069f`](https://github.com/artisam-centient/centient/commit/b1e069f855f1efd2651a29c2fa3c6a8559bee728) |
| 11-23 11:30 | Promote develop to staging: deep links from notice emails (#261) | — | #281 | `staging` | [`102f2dc`](https://github.com/artisam-centient/centient/commit/102f2dc013ecb04dd430bb929948515dce03f0e0) |
| 11-24 20:43 | feat: Soroban workspace, Stellar RPC client and cargo test in CI (M2-P2) | — | #282 | `develop` | [`cfbc696`](https://github.com/artisam-centient/centient/commit/cfbc69667966ea2c831a2bdcadf75c061f2f95b7) |
| 11-24 20:43 | chore(copy): Freighter is now Varial in the wallet UI | — | #283 | `develop` | [`029e777`](https://github.com/artisam-centient/centient/commit/029e7773756bf2493acedea754b289a2f6489b4f) |
| 11-24 21:00 | chore: turn off CodeRabbit on Centient | — | #276 | `develop` | [`e7d3e6d`](https://github.com/artisam-centient/centient/commit/e7d3e6d7c44e9406a9d6700afa60e399c427e337) |
| 11-24 21:24 | fix(stellar): abort a stalled RPC request at its deadline | — | #285 | `develop` | [`9a6dc78`](https://github.com/artisam-centient/centient/commit/9a6dc783faba855a954759986e2b9f8b941ae13f) |
| 11-24 21:35 | Promote develop to staging: Soroban prep (#244) and Varial copy | — | #284 | `staging` | [`43cf295`](https://github.com/artisam-centient/centient/commit/43cf2951fce7c16960039d4a970e49fe7df1483f) |
| 11-25 19:39 | feat(escrow): Soroban campaign-escrow contract, ADR-0014 and testnet deploy (#246) | #246 | #286 | `develop` | [`f625f2a`](https://github.com/artisam-centient/centient/commit/f625f2a3e02f78183498f2b398804d3ca214c9f4) |
| 11-25 20:49 | docs(privacy): analytics records no IP address or location | — | #287 | `develop` | [`42e6be1`](https://github.com/artisam-centient/centient/commit/42e6be1a9f5378c3644a94964695ecabf8f90bf0) |
| 11-25 21:17 | feat(email): send Centient's email through Zender instead of Resend (#268) | — | #288 | `develop` | [`d69225c`](https://github.com/artisam-centient/centient/commit/d69225cdfaef1ae5c470bb6ba8767d402a85bbd3) |
| 11-25 21:37 | Promote develop to staging: escrow contract (#246), Zender email (#268) | — | #289 | `staging` | [`1ccbd7f`](https://github.com/artisam-centient/centient/commit/1ccbd7f08add0e4599c1502c6f391eb529a79646) |

## Week 2 — D1 Partner campaign escrow pilot

| Date (Manila) | Change | Issues | PR | Into | Commit |
| --- | --- | --- | --- | --- | --- |
| 11-30 14:11 | feat(escrow): USDC SAC wiring, deploy script and generated TS client (#247) | #247 | #290 | `develop` | [`0b69366`](https://github.com/artisam-centient/centient/commit/0b69366b0713431986cd9ff4e4fee90ced5db858) |
| 11-30 14:30 | test(escrow): authorization-path and limits suite, the funding gate (#250) | #250 | #291 | `develop` | [`83dd9e3`](https://github.com/artisam-centient/centient/commit/83dd9e3d47854a103d69618bfec341756fbd407e) |
| 11-30 14:58 | feat(escrow): Stellar RPC event indexer with exactly-once crediting (#252) | #252 | #293 | `develop` | [`60bd466`](https://github.com/artisam-centient/centient/commit/60bd466a01ecce3e81d108671ce0e79d377a4bc6) |
| 11-30 15:12 | feat(partner): SEP-10 partner sign-in and stellar.toml (#245) | #245 | #292 | `develop` | [`a18773a`](https://github.com/artisam-centient/centient/commit/a18773a6c2a8db5d435ecca3401460ff6b83befd) |
| 11-30 15:27 | feat(partner): minimal partner campaign dashboard (#251) | #251 | #294 | `develop` | [`3f0ac76`](https://github.com/artisam-centient/centient/commit/3f0ac76bbda9202c3e9b5a6bdd966cebf1605867) |
| 11-30 15:27 | feat(partner): Fund with Varial (#254) | #254 | #295 | `develop` | [`6a7c105`](https://github.com/artisam-centient/centient/commit/6a7c10536455a8927e8d78304423c9ac144ff375) |
| 11-30 15:52 | fix(partner): never lose a fund's hash once it may have landed (#254) | — | #297 | `develop` | [`38d7a46`](https://github.com/artisam-centient/centient/commit/38d7a460e3ab3d535cfb1f8877337152cffe9100) |
| 11-30 16:02 | Promote develop to staging: W2 escrow pilot (#245, #247, #250, #251, #252, #254) | — | #296 | `staging` | [`cf4a3d2`](https://github.com/artisam-centient/centient/commit/cf4a3d20f73b7faf88b8cb55f616b8fafa458964) |
| 12-01 10:53 | feat(escrow): tranche release, admin refund, contract upkeep (#253, #255, #263) | #253, #255, #263 | #298 | `develop` | [`e23bcb8`](https://github.com/artisam-centient/centient/commit/e23bcb807aa475e996d496b9699d7324e9b4eec4) |
| 12-01 11:26 | fix(escrow): tranche credit stays with its campaign; 202 shown as unconfirmed (#253) | — | #300 | `develop` | [`16c3bda`](https://github.com/artisam-centient/centient/commit/16c3bdac7a7837fa42deee2c20732bb184e730cc) |
| 12-01 11:52 | fix(escrow): link and delete can't race past the escrow guards (#253) | — | #301 | `develop` | [`8d8f702`](https://github.com/artisam-centient/centient/commit/8d8f702a7864890c2565df3143de26e9dc7175a4) |
| 12-01 12:02 | Promote develop → staging: W2 tranche release, admin refund, contract upkeep (#253, #255, #263) | — | #299 | `staging` | [`588261b`](https://github.com/artisam-centient/centient/commit/588261b9b7710efba67035f06968e43d8a2b85d3) |
| 12-02 13:31 | fix(railway): pin PLATFORM_FEE_UNITS on web | — | #304 | `develop` | [`ccae839`](https://github.com/artisam-centient/centient/commit/ccae839600cdf07ea826ddea9f3b89943e4d2088) |

*Generated 2 December 2026 from `gh pr list --state merged`. It is regenerated at the end of each week.*
