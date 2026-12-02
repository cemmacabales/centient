# Week 3 — D2 Dataset export and on-chain provenance pilot

**7–13 December 2026.** ⏳ **Not started.** Gate #269.

{% hint style="info" %}
This page is the plan. It is rewritten as a report when the week closes.
{% endhint %}

## Done when

A partner downloads a versioned export from its results page, the export's Merkle root is anchored in the escrow contract, a command-line script verifies the export against that root using public Stellar RPC only, and #269 has the evidence.

## Planned issues

| Issue | Feature | Hours | Planned | Blocked by | Status |
| --- | --- | ---: | --- | --- | --- |
| #257 | **Export v2** with train/validation splits and payout provenance: each paid judgment carries its payout tx hash | 8 | Mon 7 Dec | — | 🟢 Ready |
| #258 | **Export Merkle root anchored on-chain**, through the escrow's write-once `anchor`. The co-signer signs anchors only for exports Centient generated | 5 | Tue 8 Dec | #257 | ⏳ Waiting |
| #264 | **CLI export verify script** and export guide. Public RPC only, no Centient secrets | 4 + 3 | Wed 9 Dec | #258 | ⏳ Waiting |
| #256 | **Partner results page**, behind a SEP-10 session | 6 | Thu 10 Dec | — | 🟢 Ready |
| #259 | **Lightweight quality report.** Its agreement metric is the third item in the cut order | 6 | Fri 11 Dec | — | 🟢 Ready |
| #269 | **Gate:** promote, partner data journey, verify a matching and a tampered export | — | Sat 12 – Sun 13 Dec | all of the above | ⏳ Waiting |

## Metrics this week settles

| Metric | Target |
| --- | --- |
| Paid judgments in an export carrying their payout tx hash | 100% |
| Exports anchored on-chain that verify | 100% |
| Partner routes that answer without a SEP-10 session | 0, including the new results routes |
