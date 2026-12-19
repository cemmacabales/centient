# Co-signer key rotation (#265, SOW feature 18)

How to hand a co-signer key of the payout account (or the cold reserve) to a
new holder with one two-signature `set-options` transaction, prepared for
offline signing. **Stellar testnet only** (D-7). This replaces the manual steps
in [the multisig runbook's "Recovery / rotation"](./stellar-multisig-runbook.md#recovery--rotation).

## The transaction

`scripts/signer-rotate.ts` builds one transaction with two operations, both
with the multisig account as their source:

1. `set-options`: add the new key at weight 1
2. `set-options`: set the old key's weight to 0 (removes it)

`set-options` is a high-threshold operation, so the account needs **two of its
three current signatures**. The transaction's own source (fee and sequence) is
a separate **fee account**, not the multisig account. Payouts keep using the
multisig account's sequence number, so a transaction built on it would be
invalidated by the next payout while it waits for offline signatures. The
envelope is valid for 24 hours.

Before it prepares anything, the script checks the live signer set through Stellar RPC
and refuses if the old key isn't an active weight-1 signer, the new key already
is one, the master key is named, or the swap would let one key reach the high
threshold. `submit` counts the envelope's signatures against the live set
and submits only when the fee account and two current signers have signed.

## Drill (Thu 17 Dec): rotate the payout account's policy co-signer

You need: the new policy keypair (generated offline by its new holder; only its
public key comes to the operator), a funded testnet fee account, and two current
signers' secrets (for example master and ops). Nobody pastes a secret into an
argument or an environment variable: `sign` asks for it on the terminal, hidden.

| # | Step | Who | Check |
|---|---|---|---|
| 0 | Before: `npm run signers:baseline` on web shows both accounts `ok` | operator | status page green |
| 1 | **Pause payouts**: stop the `cosigner` service on Railway. Payouts are held, not lost or refunded ("Co-signer unavailable" in [the payout failure runbook](./stellar-payout-failure-runbook.md)). The old key stops counting on-chain the moment step 4 lands, so a payout signed with it in between would fail. | operator | `/health` of the co-signer down; a `cosigner-unavailable` page is expected |
| 2 | `prepare --new G…NEW --fee-source G…FEE --out rotation.json` (with web's env, so the account and the old policy key come from `STELLAR_PLATFORM_ACCOUNT` and `STELLAR_POLICY_SIGNER_PUBLIC`) | operator | printed hash, both operations, valid until |
| 3 | `sign --in rotation.json` three times: the fee account, then two current signers. Each signer can sign on their own machine, offline; the file travels between them. Each run prints the operations first and refuses an envelope that doesn't match its plan. | key holders | "3 signature(s) on the envelope" |
| 4 | `submit --in rotation.json` | operator | `SUBMITTED <hash>`, "verified through RPC: new key active, old key removed" |
| 5 | **Monitor:** within a minute the status page shows the payout account red and Discord gets `signer-set-changed:payout` (PAGE). Record the alert's time against the tx's ledger close time. | operator | SOW metric: detected within one check (5 min) |
| 6 | Update the co-signer: set `STELLAR_POLICY_SIGNER_SECRET` (the new holder enters it) and `STELLAR_POLICY_SIGNER_PUBLIC` on the `cosigner` service, and `STELLAR_POLICY_SIGNER_PUBLIC` on `web`. Start the co-signer; redeploy web. | owner + operator | co-signer `/health` ok; startup custody check passes |
| 7 | Approve the new baseline: `npm run signers:baseline -- --approve --by "<name>" --note "#265 drill: policy key rotated, tx <hash>"` | owner | status page green again; a row in `signer_baseline_approvals` |
| 8 | **Payout settles with the new key:** let the held payouts go out (or answer one task), then check the tx on stellar.expert carries the new policy key's signature. | operator | a settled payout after the rotation |
| 9 | Post the evidence on #265: the rotation tx hash, the alert time vs the ledger close time, the post-rotation payout tx, the approval row | operator | |

### Rolling back

Before step 4 nothing has changed on-chain: delete `rotation.json` and start
the co-signer again. After step 4, rotating back is the same procedure with
`--new <old key> --old <new key>`.

## Rehearsal with throwaway keys (2026-12-14)

The full tool was run on testnet against a throwaway 2-of-3 account (none of
the deployment's keys), to prove it before the drill:

| Item | Value |
| --- | --- |
| Account | [`GCZFSFHT…OPNMV`](https://stellar.expert/explorer/testnet/account/GCZFSFHTLGVUYP65VGWNFQPF7CWCX2NQ4UYINJCRSRE4LUBRNUOOPNMV) (2-of-3 set up by tx [`9888d967…`](https://stellar.expert/explorer/testnet/tx/9888d967bb494fc704b40e7b877091255bbf2df40242ca84b4166725e0f1341d)) |
| Fee account | `GCORY6L4…WUBQW` |
| Rotation tx | [`63307047d084d4d442e684a5f22af982e1067de212ec0f6cee67d91f103a960d`](https://stellar.expert/explorer/testnet/tx/63307047d084d4d442e684a5f22af982e1067de212ec0f6cee67d91f103a960d), ledger 6239080, signed by the fee account, ops and master |
| Swap | policy `GA2IYS…WS2E` (weight 1 → 0), new `GBYA6O…R7UL` (weight 1) |

```text
2026-12-14T03:30:46Z status=ok ledger=6239078              ← baseline matches before the rotation
SUBMITTED 63307047…960d at ledger 6239080
verified through RPC: new key active, old key removed
2026-12-14T03:30:55Z status=changed ledger=6239080         ← the monitor's next read
  signer added GBYA6O…R7UL (weight 1)
  signer removed GA2IYS…WS2E (weight 1)
  ALERT PAGE signer-set-changed:payout: Payout account signer set changed
```
