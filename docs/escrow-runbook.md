# Campaign escrow runbook

Operating the Soroban campaign escrow (`contracts/escrow`, #246). The design
and who holds which key are in
[ADR-0014](adr/0014-campaign-escrow-and-key-custody.md). **Stellar testnet
only** (D-7). The full escrow journey (fund → release → pay → refund) joins this
runbook with #266.

## Funding gate

> **No partner funds the escrow until [#250](https://github.com/webnxt-2030/Centient/issues/250)
> is closed.** #250 is the contract's authorization-path test suite. Until it
> passes, the only USDC that may enter a deployment is Centient's own test
> funding (#247). If #250 finds a defect, the fix is a fresh deployment
> (below), never a patch.

The suite has two halves, and both must pass for a new wasm before it goes live:

- `npm run contracts:test` runs `contracts/escrow/src/test_auth.rs`. Every
  entry point runs under strict per-call authorization, with no
  `mock_all_auths`, so each test shows who may and who may not make the call.
  It also covers the cap, balance, one-a-day and 24 h limits, a constructor
  that can't run again, settings no call can change, no upgrade path, and TTL
  extension on every write.
- `npm run escrow:auth-paths` (testnet) covers what a unit test can't: the
  payout account's 2-of-3 threshold. It makes a throwaway 2-of-3 admin and
  deploys a fresh escrow for it with `deploy.sh`. It then checks that
  `queue_release`, `refund` and `anchor` are refused with one signature, both
  as the transaction source (`txBadAuth`) and as a signed auth entry, and
  accepted with two. It also checks that `reclaim` needs only the funder.
  Every USDC unit goes back to the funder. Run it with a partner test wallet:

  ```bash
  ESCROW_FUNDER_SECRET=$(stellar keys show centient-partner-test) STELLAR_NETWORK=testnet \
    npm run escrow:auth-paths -- --log /tmp/auth-paths.md
  ```

## Deployments

The row marked **Live** is the one `ESCROW_CONTRACT_ID` names (production sets
it in `.railway/railway.ts`). A superseded deployment is never deleted: it stays
open for `refund` and `reclaim` until it holds nothing.

| Deployed | Contract | Wasm hash (SHA-256) | Source | Status |
|---|---|---|---|---|
| 2026-11-25 | [`CDR5R7WRYSOTL5SWFL66L3N5ZRKODU6K3NFRX4V4TNCXPTFDNLDNIXUU`](https://stellar.expert/explorer/testnet/contract/CDR5R7WRYSOTL5SWFL66L3N5ZRKODU6K3NFRX4V4TNCXPTFDNLDNIXUU) | `773e91b05caf6b3e99d3a0a02aef80315dc0769c952822895c2367239f1e0e9a` | #246 | Live, unfunded (funding gate) |
| 2026-11-30 | [`CA2MI2SE5YU65ILZBT2M2VRV5UAS4OQR55P6Y4K6KLTWHMUJ5BGFYDDB`](https://stellar.expert/explorer/testnet/contract/CA2MI2SE5YU65ILZBT2M2VRV5UAS4OQR55P6Y4K6KLTWHMUJ5BGFYDDB) | `773e91b0…` (same wasm) | #247 | Not configured anywhere. The first run of `scripts/escrow/deploy.sh` ([deploy tx `ece78d85…`](https://stellar.expert/explorer/testnet/tx/ece78d85b26b8a1c391cae06fe2ac441494eb5e46ff3cd18850899548334e407)) and the app client's write check: 1 USDC from a throwaway Centient test key `GB4X5Q4I…3PEZNP` ([fund tx `0f800746…`](https://stellar.expert/explorer/testnet/tx/0f8007467740fc30c08fe5e12ad76ec0d7c79a9aeac21b369207a363f8f24893)), held under campaign `ad8f4852-2b8c-40df-846b-7b8124a1f47a`. Nothing else funds it. |

Its fixed settings, read back from the contract with `config`:

| Setting | Value |
|---|---|
| `admin` | [`GCP34RITQIVSLHS5T4XZRENIBUS3T7FHL3VSR24GK7HPMHGAAKWK4BUO`](https://stellar.expert/explorer/testnet/account/GCP34RITQIVSLHS5T4XZRENIBUS3T7FHL3VSR24GK7HPMHGAAKWK4BUO), the hot payout account (`STELLAR_PLATFORM_ACCOUNT`, thresholds 2/2/2) |
| `token` | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`, the SAC of testnet USDC (`USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`) |
| `payout` | `GCP34RITQIVSLHS5T4XZRENIBUS3T7FHL3VSR24GK7HPMHGAAKWK4BUO`, the same payout account |

Transactions: wasm upload
[`250d8c40…`](https://stellar.expert/explorer/testnet/tx/250d8c40d77f1c9bd9701840ef242f04d09968f716ccbc9a0fd5a42760219e46),
deploy and constructor
[`119f855c…`](https://stellar.expert/explorer/testnet/tx/119f855cbbb6c473c5d2c60159f8d69615923ed6ef397f4bc0957422c5c27406).
Deployer `GCVG5ZCKATY3SWD7UY2OYYJXPBRTEJY4G5GL5OEEOZ7ND4XINR46UMV5`, a
friendbot-funded testnet key in the stellar-cli key store. It has no role in
the contract.

## Deploy a new version

One script does it all, and every run deploys a **new** contract:

```bash
ESCROW_ADMIN=<PAYOUT_ACCOUNT> npm run escrow:deploy
```

From a merged commit, it:

1. builds the wasm (`stellar contract build --locked`) and prints its SHA-256;
2. makes or reuses the testnet deployer `centient-escrow-deployer` (friendbot),
   and **refuses if the deployer is a signer on the payout account** (read from
   Horizon). A payout signer is never a deployer, a SEP-10 key or a SEP-7 key;
3. looks up the USDC Stellar Asset Contract
   (`stellar contract id asset --asset USDC:<issuer>`) and deploys it only if
   it doesn't exist yet (on testnet it does);
4. uploads the wasm, deploys it with `--admin`, `--token` (the SAC) and
   `--payout`, then **verifies** the result: `config` must show the payout
   account twice and the SAC, and the interface must have no upgrade or
   admin-change function;
5. prints the contract ID, the wasm hash and the line to set.

Settings come from the environment: `ESCROW_ADMIN` (falls back to
`STELLAR_PLATFORM_ACCOUNT`), `ESCROW_PAYOUT` (defaults to the admin),
`STELLAR_USDC_ISSUER` (defaults to Circle's testnet issuer), `ESCROW_DEPLOYER`.
The network is pinned to testnet whatever the environment says (D-7).

Then switch over:

1. Add a row to the table above and mark the old one superseded.
2. Set `ESCROW_CONTRACT_ID` to the new ID in `.railway/railway.ts` (web), then
   `railway config plan` and `railway config apply`. Locally, set it in
   `.env.local`.
3. After the deploy, `https://centient.work/api/health/escrow` must answer
   `"status": "ok"` with the new ID.

To re-check an existing deployment without deploying:

```bash
ESCROW_ADMIN=<PAYOUT_ACCOUNT> scripts/escrow/deploy.sh --verify <CONTRACT_ID>
```

If the contract changed, regenerate the TypeScript client in the same PR
(`npm run contracts:bindings`, below).

## The app's client

`lib/stellar/escrow` is the only code that calls the contract. It wraps the
generated client `lib/stellar/escrow/client.generated.ts`
(`stellar contract bindings typescript` output, made by
`scripts/escrow/bindings.sh`; never edit it by hand, and
`scripts/escrow/bindings.sh --check` fails if it is stale). It binds
`ESCROW_CONTRACT_ID`, the network passphrase and `STELLAR_RPC_URL` with the RPC
module's deadline.

- **Reads** (`config`, `balance`, `campaign`) are simulations. An unknown
  campaign reads as `null`.
- **Writes** are simulate → sign → send → poll `getTransaction` (up to 60 s);
  only `SUCCESS` returns, with the hash and ledger. A refused simulation is
  never signed. Contract refusals surface as `EscrowError` with the contract's
  error name (`CampaignNotFound`, `AboveBalance`, …).
- **Who signs** is the caller's: the partner's wallet (Varial) for `fund` and
  `reclaim`; the payout account's two signers for the others (#253).

`/api/health/escrow` reads `config` through it on every request.

### Test fund

A test `fund` from a testnet wallet, through the same client:

```bash
stellar keys add centient-partner --secret-key     # once; paste the partner test secret
ESCROW_FUNDER_SECRET=$(stellar keys show centient-partner) \
ESCROW_CONTRACT_ID=<CONTRACT_ID> STELLAR_NETWORK=testnet \
STELLAR_USDC_ISSUER=GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5 \
  npm run escrow:fund-test -- --amount 1 --cap 0.5
```

It funds a new campaign UUID (or `--campaign <uuid>`), prints the transaction
and its stellar.expert link, reads `balance` back and fails unless `funded`
grew by exactly the amount moved. The wallet's classic USDC balance drops by
the same amount: classic USDC and the SAC are one asset.

## Read a campaign

Reads need no signature. Simulate them with any funded testnet key:

```bash
stellar contract invoke --id <CONTRACT_ID> --source-account centient-escrow-deployer \
  --network testnet --send=no -- balance --campaign <CAMPAIGN_UUID>
```

`campaign` returns the full state (funder, cap, totals, queued tranche),
`anchored --campaign … --export …` returns an anchored root. An unknown
campaign answers `Error(Contract, #3)`. The codes are listed in
`contracts/escrow/src/lib.rs`.

## Event indexer

`escrow-index-cron` calls `POST /api/cron/escrow-index` every 5 minutes (#252). It pages Stellar RPC `getEvents` for `ESCROW_CONTRACT_ID` from the cursor in `escrow_index_cursors`, and records each `funded`, `release_queued`, `released`, `refunded`, `reclaimed` and `anchored` event once in `escrow_events`. The primary key is the RPC event ID. Only an event's first insert updates the campaign's totals in `escrow_campaign_credits`, so a replay or an overlapping run credits nothing. Each page's events and the cursor after it commit together.

- **First run:** starts at `ESCROW_INDEX_START_LEDGER`, set in `.railway/railway.ts` to a ledger before the live escrow's first event.
- **Lag:** `GET /api/health/escrow-indexer` reports how many ledgers the index is behind RPC right now. It answers 503 past `ESCROW_INDEX_MAX_LAG_LEDGERS` (default 720, about an hour). F20's alert (#263) reads it.
- **Gap:** RPC keeps about 7 days of events. If the cursor falls out of that window, the indexer sets `gapDetected`, pages Discord and stops, instead of skipping. To recover:
  1. Rebuild the missing range from an archive RPC, or from the contract's state through `balance()`/`campaign()`.
  2. Clear `gapDetected` and set `cursor` to null with `startLedger` inside the window.
- **Check it on testnet:**

  ```bash
  DATABASE_URL=<a test database> ESCROW_CONTRACT_ID=C… STELLAR_NETWORK=testnet \
    npm run escrow:index-run -- --from <ledger>
  ```

  It indexes from that ledger, then forgets the cursor and replays the same range. The replay must record 0 events and leave every credit unchanged.

## Release a tranche (#253)

The payout account (2-of-3) queues a tranche; anyone executes it 24 h later.
It lands in the payout account, which pays contributors.

1. **Link the campaign.** In **Admin → Escrow**, give the partner campaign the
   id of the Centient campaign its tranches fund (`POST /api/admin/escrow/<id>/link`).
   Queueing is refused until it is linked: the release credits the linked
   campaign once, when it is indexed, and a link made later can't backfill it.
2. **Queue.** Enter the tranche in USDC and press **Queue tranche**
   (`POST /api/admin/escrow/<id>/queue` with `{ "amount": "1.5" }`, SUPER_ADMIN).
   The app builds `queue_release(campaign, amount)` with the payout account as
   source, signs it with the ops key, and asks the policy co-signer for the
   second signature. The co-signer reads the campaign through Stellar RPC and
   signs only if the campaign is a Centient partner campaign, open, with nothing
   queued, and the tranche is within the funder's cap and the escrowed balance.
   The contract checks cap and balance again (`AboveTrancheCap`, `AboveBalance`).
   It takes the payouts' sequence lock, so it never races a payout.
3. **Execute.** `escrow-upkeep-cron` (below) executes it on its first run after
   the 24 h delay. By hand, with any funded testnet key:

   ```bash
   stellar contract invoke --id $ESCROW_CONTRACT_ID --source <key> --network testnet -- \
     execute_release --campaign <id>
   ```

4. **Credit and notice.** The indexer records `released` once. In the same
   transaction it credits the linked Centient campaign's balance (a `DEPOSIT`
   in `balance_ledger` noted with the tx hash), then queues #260's
   `funded_work_available` notice (`source: tranche_release`, keyed on the tx
   hash, so a replay sends nothing twice).

**Contributor payouts stay inside released tranches.** For a payout from a
campaign that escrow funds, the co-signer adds up what that campaign has paid
(payouts with a hash, or an envelope that may still land, plus what it has
signed and not yet seen land) and refuses with `above_released_tranches` if
this payout would go past the `released` total it reads through RPC. Its role
reads only the columns it needs (`tasks.id, campaignId`;
`partner_campaigns.id, campaignId, contractId, partnerAccount`), granted by
migration `20261201090000_cosigner_escrow_grants`.

## Refund (#255)

**Refund to funder** in Admin → Escrow (`POST /api/admin/escrow/<id>/refund`)
calls `refund(campaign)` with the ops key and the co-signer. The contract pays
the unreleased balance only to the recorded funder and closes the campaign.
The co-signer also checks that funder against the partner Centient recorded
for the campaign, and refuses a refund with nothing unreleased.

- **Nothing unreleased:** the app answers with a message and signs nothing.
- **Not escrowed:** a Centient campaign that isn't a partner campaign keeps
  #163's ledger refund on its own admin page. This route only acts on partner
  campaigns.
- The partner's dashboard shows it closed and the indexer records `refunded`.

## Contract upkeep (#263)

`escrow-upkeep-cron` calls `POST /api/cron/escrow-upkeep` hourly (minute 7).
It signs with `ESCROW_UPKEEP_SECRET`, a fee-only testnet key: a little XLM, no
USDC, never a payout or reserve signer (the startup custody check refuses it
if it is one). Each run:

1. indexes new events, executes every queued tranche whose 24 h delay has
   passed, and indexes again;
2. reads the TTL of the contract instance, its code, every campaign the index
   knows and every anchored root, and extends any under 20 days out to 30
   (`ExtendFootprintTTL`, up to 20 keys a transaction);
3. pages Discord (and Sentry) when the indexer is lagging past
   `ESCROW_INDEX_MAX_LAG_LEDGERS`, has a gap, or never ran.

Top the upkeep key up with friendbot if its XLM runs low.

### Restore an archived entry

A persistent entry whose TTL runs out is archived, not deleted. Calls that
touch it fail until it is restored. The upkeep job restores any archived key it
knows before extending it. By hand:

1. Find the key. The instance and code keys come from the contract id;
   a campaign is `DataKey::Campaign(id)`, an anchor `DataKey::Anchor(id, export)`
   (see `campaignKey` / `anchorKey` in `lib/stellar/escrow/upkeep.ts`).
2. Restore it, then extend it:

   ```bash
   # The contract instance and code
   stellar contract restore --id $ESCROW_CONTRACT_ID --source <key> --network testnet
   stellar contract extend  --id $ESCROW_CONTRACT_ID --source <key> --network testnet --ledgers-to-extend 518400

   # One campaign entry (the ScVal key: campaignKey(contract, id).contractData().key().toXDR("base64"))
   stellar contract restore --key-xdr <base64 ScVal key> --id $ESCROW_CONTRACT_ID --durability persistent \
     --source <key> --network testnet
   ```

3. Run the upkeep once (`npm run escrow:upkeep -- --force`) to push everything
   back out to 30 days, and check the transactions on stellar.expert.
