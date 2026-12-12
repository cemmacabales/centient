# Dataset export (v2)

A campaign's judgments ship as a **versioned export**: one JSONL file and one CSV
file with the same rows. A version is generated once and stored as it was
generated, so the file you download today is byte-for-byte the file you download
next month, and its hashes always describe it.

Exports are created and downloaded from the admin campaign page (**Export →
Versioned exports**). A partner downloads them from its results page
(`/partner/campaigns/<partner campaign id>`, behind a SEP-10 session, #256),
which lists each version's row count and anchor tx, and shows the export id,
campaign key and contract that `export:verify` needs. The partner download is
`GET /api/partner/campaigns/<id>/exports/<export id>?format=jsonl|csv`, with the
same bytes and `X-Export-*` headers as the admin one.

## Versions

| Field | Meaning |
|---|---|
| `version` | 1, 2, 3 … per campaign. Each **New version** builds the export from the campaign's judgments at that moment. |
| `schema` | `centient.export.v2` |
| `rowCount` | Judgments in the file. Gold checks and [test accounts](#test-accounts) are never exported. |
| `paidRowCount` | Rows that carry a payout tx hash. |
| `jsonlSha256`, `csvSha256` | SHA-256 of the exact file bytes, lowercase hex. The download also sends it as `X-Export-Sha256`. |

Two versions built from the same judgments are byte-identical. A version built
after another payout lands differs only in that row's payout fields.

Check a download against its recorded hash:

```bash
shasum -a 256 campaign_v1.jsonl
```

## Test accounts

Judgments from automated or team test accounts are left out of every export. An
account counts as one when `users.isTestAccount` is true. Mark accounts by wallet:

```bash
npm run accounts:mark-test -- G…A G…B            # dry run: lists what would change
npm run accounts:mark-test -- --apply G…A G…B    # writes it
```

Marking an account doesn't change versions that already exist. Create a new
version afterwards to leave its judgments out.

The partner results page still counts those judgments and their payouts, because
its figures match the ledger and that money was spent. So an export can have
fewer rows than the page's judgment count.

## Rows

Rows are ordered by `created_at` (oldest first), with ties broken by `judgment_id`. Every row has these fields, in this order. The order is the same in JSONL keys and CSV columns.

| Field | Type | Meaning |
|---|---|---|
| `judgment_id` | string | The judgment (submission) id. |
| `campaign_id` | string | The Centient campaign id. |
| `task_id` | string | The task the judgment answers. |
| `split` | `train` \| `validation` \| `test` | See [Splits](#splits). |
| `prompt` | string | The task prompt. |
| `response_a`, `response_b` | string | The two responses shown. |
| `chosen_side` | `A` \| `B` | The side the contributor picked. |
| `chosen`, `rejected` | string | The picked response and the other one. |
| `reason` | string | The contributor's reason. |
| `category` | string \| null | The task category. |
| `model_a`, `model_b` | string \| null | The models behind each response, when known. |
| `contributor` | string | The contributor's Stellar wallet (`G…`), or `user:` followed by 16 hex characters (the start of SHA-256 of their user id) when no wallet is linked. |
| `contributor_tier` | string \| null | The contributor's tier when they answered. |
| `payout_tx_hash` | string \| null | The payout transaction for this judgment, when the network accepted it (payout status `sent` or `confirmed`). |
| `payout_tx_url` | string \| null | That transaction on stellar.expert. |
| `created_at` | string | When the judgment was submitted, ISO 8601 UTC. |

### Encodings

- **JSONL**: UTF-8. One JSON object per line, keys in the order above, no spaces, and every line ends in `\n`, the last one included. Nulls are JSON `null`. A campaign with no judgments gives an empty file.
- **CSV**: UTF-8. A header row with the field names, then one line per row, lines ending in `\n`. A field containing `,`, `"`, CR or LF is wrapped in double quotes, with inner quotes doubled (RFC 4180). Null is an empty field. A field starting with `=`, `+`, `-`, `@`, tab or CR gets a leading `'` so spreadsheet apps open it as text, not a formula. Use the JSONL file for the exact text.

## Splits

Each judgment's split depends only on its id, so it never changes between versions:

1. Take SHA-256 of the UTF-8 string `centient-split-v1:<judgment_id>`.
2. Read its first 4 bytes as a big-endian unsigned integer and take it modulo 100.
3. 0–79 is `train`, 80–89 is `validation`, 90–99 is `test`.

```bash
printf 'centient-split-v1:judgment-13' | openssl dgst -sha256
# bd65de5f… → 0xbd65de5f % 100 = 87 → validation
```

## Payout provenance

Every judgment whose payout the network accepted carries `payout_tx_hash` and a
`payout_tx_url` that opens the payment on stellar.expert (testnet). A payout
whose outcome is still unknown (being reconciled) carries no hash until it
resolves. A later version then picks it up.

## Merkle root and on-chain anchor

Each version with at least one row has a **Merkle root** over its JSONL file.
For a partner escrow campaign, the root is anchored in the escrow contract, so
anyone can check that the file they hold is the file Centient published.

### Leaf encoding and ordering

1. Split the JSONL file on `\n`. Drop the empty piece after the final newline. Each remaining line is one leaf, in file order (the row order above). A non-empty file that doesn't end in `\n` isn't a valid export and has no root.
2. `leaf = SHA-256(0x00 || line)`, where `line` is the line's UTF-8 bytes without its `\n`.
3. `node = SHA-256(0x01 || left || right)`, pairing nodes left to right.
4. When a level has an odd number of nodes, its last node moves up to the next level unchanged.
5. The root is the single node left: 32 bytes, shown as 64 lowercase hex characters.

The `0x00` and `0x01` prefixes stop a leaf from passing for an inner node. An
export with no rows has no root and isn't anchored.

### Anchoring

When an export version is created for a campaign that a partner funds through
the escrow, Centient calls the contract's
`anchor(campaign, export, root)`:

- `campaign` is the escrow campaign key: the partner campaign id.
- `export` is the version's export id.
- `root` is the 32-byte Merkle root.

The call needs the payout account's two signatures. The policy co-signer signs
only after it recomputes the root itself from the export Centient stored. Roots
are write-once.

The anchor transaction is listed with the version (`anchorTxHash`, which opens
on stellar.expert). Anyone can read the root back through Stellar RPC with the
contract's read-only `anchored(campaign, export)`.

## Verify an export

`scripts/export-verify.ts` checks an export file against the root anchored
on-chain. It needs only Node.js 22+, this repository (`npm ci`) and a public
Stellar RPC. It reads no environment variables and needs no Centient account,
key or server.

```bash
npm run -s export:verify -- campaign_v1.jsonl \
  --contract <escrow contract id> \
  --campaign <escrow campaign key> \
  --export <export id>
```

| Argument | Where to find it |
|---|---|
| file | The version's JSONL download. CSV isn't verifiable: the root is over the JSONL lines. |
| `--contract` | The escrow contract (testnet: `CDR5R7WRYSOTL5SWFL66L3N5ZRKODU6K3NFRX4V4TNCXPTFDNLDNIXUU`). |
| `--campaign` | The partner campaign id: the escrow campaign key the root is stored under. |
| `--export` | The export id (`X-Export-Id` on the download). |
| `--network` | `testnet` (default) or `public`. |
| `--rpc` | Optional. Any Soroban RPC. Defaults to `https://soroban-testnet.stellar.org` on testnet. |

The script recomputes the file's Merkle root as described above. It reads the
anchored root by simulating the contract's read-only
`anchored(campaign, export)`, so nothing is signed or sent. Then it prints one
of:

| Output | Exit code |
|---|---|
| `MATCH`: the file is exactly the anchored export | 0 |
| `MISMATCH`: the file differs from the anchored export, even by one byte (a missing final newline included) | 1 |
| `NOT ANCHORED`: the contract holds no root for this export | 2 |
| `EMPTY`: the file has no rows | 3 |
| Bad arguments (usage printed) | 64 |
| RPC or file error | 70 |

Example:

```text
file      campaign_v1.jsonl
contract  CDR5R7…NIXUU (testnet, https://soroban-testnet.stellar.org)
campaign  <campaign key>
export    <export id>
MATCH: 3 rows, root 6e69…4c06 equals the root anchored on-chain
```
