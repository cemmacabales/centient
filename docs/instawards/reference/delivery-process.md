# How work is delivered

The same cycle runs every week, and each change passes the same gates. Sprint 2 changed the cycle and the review gates; see [Sprint 2](#sprint-2) at the end of this page. The sections before it describe Sprint 1.

## The weekly cycle

| Slot | What happens | Output |
| --- | --- | --- |
| **Mon–Wed** | The epic's issues are implemented **one at a time**, each through CI → review → human merge | Everything merged is on `develop` |
| **Wed, end of day** | **Development cut.** The epic's implementation is done | The tested SHA is frozen |
| **Thu–Fri** | **Manual QA** of the complete epic against that one build, in the epic's gate issue | A verdict naming the SHA |
| **Fri, end of day** | If QA passes, the QA-passed SHA is promoted | `staging` updated |
| **Sat** | SDF review. Required fixes are handled the same day | A fix list |

A Saturday fix is not a shortcut. It re-enters development → CI → review → merge → QA before it counts, and it takes time from the next epic's Monday.

## One issue, one branch, one PR

1. Pick the single issue whose dependencies are all closed. Nothing else is in flight.
2. Create a dedicated branch from `develop` and implement by hand.
3. Open a PR into `develop` that links its issue and epic. CI must be green.
4. Review the **current head SHA**, and record `CLAUDE REVIEW <full-head-sha> P0:0 P1:0`.
5. The builder merges. No bot ever merges.
6. Close the issue on merge, then release exactly one successor.

## Gates

| Gate | Where | What it proves |
| --- | --- | --- |
| `build` | CI, every PR | Migrations, the full test suite, typecheck and the production build |
| `payments-lane` | CI, every PR | The payment-critical suite on its own, including the no-single-key guard |
| `verify-commit-identities`, `single-contributor/verified` | CI, every PR | Every authored commit belongs to the builder, with no AI or bot co-author |
| CodeRabbit | Every PR | Automated review; threads are resolved before merge |
| `CLAUDE REVIEW <sha> P0:0 P1:0` | Comment | No blocking findings at that exact head |
| `QA PASSED <full-tested-sha>` | Comment on the epic's gate issue | A human ran the epic's journeys end to end **on that SHA** |

**The SHA rule.** A pass is bound to one exact commit. If anything merges afterwards, the pass is void and the epic is re-tested at the new SHA. There is no "it was only a small change".

## Branches

```
feature/issue-N  →  develop  →  staging  →  main
                    (integration)  (beta.centient.work)  (released deliverables)
```

## Epic gates

| Epic | Gate issue | QA window | Status |
| --- | --- | --- | --- |
| 1 | #80 (readiness #13) | 10–11 Sep | ✅ `QA:PASSED` 28/28 at `263be4c` |
| 2 | #31 | 17–18 Sep | ✅ `QA PASSED` at `8f660cc` on 21 Sep, 38/40 executed, 2 accepted as residual |
| 3 | #41 | 24–25 Sep | ✅ `QA PASSED` at `1fde77d` on 24 Sep, 65 of 68 cases passed |
| 4 | #53 | 1–2 Oct | ✅ `QA PASSED` at `e9c28ad` on 3 Oct, 35/36 passed and the 36th is the approval itself |

## Red lines

* Testnet only (D-7). Never submit a mainnet transaction.
* Never retry an ambiguous payout. Reconcile it, because a blind retry is how a double payment happens.
* Never mix up testnet and mainnet in a report. Redact keys, seeds and raw logs.

## Sprint 2

**One deliverable per week.** Each week's issues are built one at a time, then the week's gate issue promotes the deliverable and posts its evidence. There is no separate Thursday–Friday QA window. The gate runs the deliverable's journeys end to end on the promoted SHA.

### One issue, one branch, one PR

1. Branch off `develop` for the single issue in flight, and open a PR with tests.
2. GitHub Actions `CI` is green: `build` (migrations, the full test suite, typecheck, `cargo test` for the contracts, the production build) and `payments-lane`.
3. The owner reviews the PR by hand. Every review thread is resolved.
4. The owner merges, or names the PR for someone else to merge. No bot merges.
5. The issue closes with its evidence (tx hashes, links) and its roadmap row is updated.

| Gate | Sprint 2 |
| --- | --- |
| GitHub Actions `CI` (`build`, `payments-lane`) | Required on every PR. Back as the gate since 23 Nov; `scripts/ci-local.sh <sha>` is the fallback |
| `verify-commit-identities`, `single-contributor/verified` | Unchanged: every authored commit belongs to the builder, with no AI or bot co-author |
| CodeRabbit | **Off** since 24 Nov (`.coderabbit.yaml`) |
| Codex review | **Not used** since 23 Nov. A thread an automated reviewer leaves anyway is an ordinary comment |
| Owner review | **Required.** The owner reviews every PR by hand |

### How a week ships

1. Promote `develop` → `staging` with a promotion PR.
2. Apply infrastructure changes with `railway config apply` from `.railway/railway.ts` (plan first, 0 destroys expected).
3. Check the build on [beta.centient.work](https://beta.centient.work), then redeploy `web` (and the co-signer when it changed) for [centient.work](https://centient.work).
4. Confirm [`/api/version`](https://centient.work/api/version) reports the promoted SHA.
5. Run the deliverable's journeys end to end on testnet and post the evidence on the week's gate issue.
6. Push the same SHAs to both public mirrors, so every evidence link resolves.

A `develop` merge alone ships nothing.

### Week gates

| Week | Deliverable | Gate issue | Status |
| --- | --- | --- | --- |
| 1 | D3 Contributor email | #268 | ✅ Closed 26 Nov at [`1ccbd7f`](https://github.com/artisam-centient/centient/commit/1ccbd7f08add0e4599c1502c6f391eb529a79646) |
| 2 | D1 Partner campaign escrow | #266 | ✅ Closed 2 Dec at [`588261b`](https://github.com/artisam-centient/centient/commit/588261b9b7710efba67035f06968e43d8a2b85d3) |
| 3 | D2 Dataset export and provenance | #269 | ⏳ 12–13 Dec |
| 4 | D4 Payout security and on-chain proof | #270 | ⏳ 18–19 Dec |
| Release | Regression on one frozen SHA, CI green, evidence index | #267 | ⏳ 21–22 Dec |

