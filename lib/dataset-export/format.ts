// Dataset export v2 (#257): the row format, the split rule and the two file
// encodings. Everything here is pure, so the same rows always give the same
// bytes (docs/dataset-export.md is the public description of all of it).
import { createHash } from "node:crypto";

export const EXPORT_SCHEMA = "centient.export.v2";

/** The split seed. Changing it changes every split, so it is part of the format. */
export const SPLIT_SEED = "centient-split-v1";

export type Split = "train" | "validation" | "test";

/**
 * Deterministic split: SHA-256 of `"<seed>:<judgment id>"`, the first four
 * bytes as a big-endian unsigned integer, modulo 100. 0–79 train, 80–89
 * validation, 90–99 test.
 */
export function splitFor(judgmentId: string): Split {
  const digest = createHash("sha256").update(`${SPLIT_SEED}:${judgmentId}`, "utf8").digest();
  const bucket = digest.readUInt32BE(0) % 100;
  if (bucket < 80) return "train";
  if (bucket < 90) return "validation";
  return "test";
}

/** One judgment as it appears in the export. Key order here is the file's key order. */
export interface ExportRow {
  judgment_id: string;
  campaign_id: string;
  task_id: string;
  split: Split;
  prompt: string;
  response_a: string;
  response_b: string;
  chosen_side: string;
  chosen: string;
  rejected: string;
  reason: string;
  category: string | null;
  model_a: string | null;
  model_b: string | null;
  contributor: string;
  contributor_tier: string | null;
  payout_tx_hash: string | null;
  payout_tx_url: string | null;
  created_at: string;
}

/** What one judgment is built from: the database's view, before formatting. */
export interface JudgmentInput {
  id: string;
  campaignId: string;
  taskId: string;
  prompt: string;
  responseA: string;
  responseB: string;
  choice: string;
  reason: string;
  category: string | null;
  modelA: string | null;
  modelB: string | null;
  walletAddress: string | null;
  userId: string;
  tier: string | null;
  /** Set only for a payout the network accepted (payout status `sent` or `confirmed`). */
  payoutTxHash: string | null;
  createdAt: Date;
}

export const CSV_COLUMNS: readonly (keyof ExportRow)[] = [
  "judgment_id",
  "campaign_id",
  "task_id",
  "split",
  "prompt",
  "response_a",
  "response_b",
  "chosen_side",
  "chosen",
  "rejected",
  "reason",
  "category",
  "model_a",
  "model_b",
  "contributor",
  "contributor_tier",
  "payout_tx_hash",
  "payout_tx_url",
  "created_at",
];

/**
 * A contributor with no linked wallet gets a stable pseudonym instead:
 * `user:` and the first 16 hex characters of SHA-256 of their user id.
 */
export function contributorRef(walletAddress: string | null, userId: string): string {
  if (walletAddress) return walletAddress;
  return `user:${createHash("sha256").update(userId, "utf8").digest("hex").slice(0, 16)}`;
}

export function txUrl(explorerBase: string, hash: string): string {
  return `${explorerBase.replace(/\/+$/, "")}/tx/${hash}`;
}

export function toRow(input: JudgmentInput, explorerBase: string): ExportRow {
  const chosenA = input.choice === "A";
  return {
    judgment_id: input.id,
    campaign_id: input.campaignId,
    task_id: input.taskId,
    split: splitFor(input.id),
    prompt: input.prompt,
    response_a: input.responseA,
    response_b: input.responseB,
    chosen_side: input.choice,
    chosen: chosenA ? input.responseA : input.responseB,
    rejected: chosenA ? input.responseB : input.responseA,
    reason: input.reason,
    category: input.category,
    model_a: input.modelA,
    model_b: input.modelB,
    contributor: contributorRef(input.walletAddress, input.userId),
    contributor_tier: input.tier,
    payout_tx_hash: input.payoutTxHash,
    payout_tx_url: input.payoutTxHash ? txUrl(explorerBase, input.payoutTxHash) : null,
    created_at: input.createdAt.toISOString(),
  };
}

/** Rows in file order: oldest judgment first, ties broken by id. */
export function orderRows(rows: readonly ExportRow[]): ExportRow[] {
  return [...rows].sort((a, b) =>
    a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.judgment_id < b.judgment_id ? -1 : a.judgment_id > b.judgment_id ? 1 : 0,
  );
}

/** One row as its JSONL line: the keys in {@link CSV_COLUMNS} order, no spaces, no trailing newline. */
export function jsonLine(row: ExportRow): string {
  const ordered: Record<string, unknown> = {};
  for (const key of CSV_COLUMNS) ordered[key] = row[key];
  return JSON.stringify(ordered);
}

/** JSONL: one line per row, each ending in `\n`. An empty export is an empty file. */
export function toJsonl(rows: readonly ExportRow[]): string {
  return rows.map((r) => `${jsonLine(r)}\n`).join("");
}

/**
 * A cell a spreadsheet would read as a formula (it starts with `=`, `+`, `-`,
 * `@`, tab or CR) gets a leading `'`, so contributor text opens as text
 * (OWASP CSV injection). JSONL is the canonical file and is never altered.
 */
function neutralizeFormula(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

function csvField(value: string | null): string {
  if (value === null) return "";
  const safe = neutralizeFormula(value);
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** CSV (RFC 4180 quoting, `\n` line ends): a header row, then one line per row. Null is an empty field; formula-leading cells get a `'`. */
export function toCsv(rows: readonly ExportRow[]): string {
  const lines = [CSV_COLUMNS.join(",")];
  for (const row of rows) lines.push(CSV_COLUMNS.map((c) => csvField(row[c])).join(","));
  return `${lines.join("\n")}\n`;
}

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export interface BuiltExport {
  rows: ExportRow[];
  jsonl: string;
  csv: string;
  jsonlSha256: string;
  csvSha256: string;
  paidRowCount: number;
}

/** Build both files from judgments. Input order doesn't matter. */
export function buildExport(inputs: readonly JudgmentInput[], explorerBase: string): BuiltExport {
  const rows = orderRows(inputs.map((i) => toRow(i, explorerBase)));
  const jsonl = toJsonl(rows);
  const csv = toCsv(rows);
  return {
    rows,
    jsonl,
    csv,
    jsonlSha256: sha256Hex(jsonl),
    csvSha256: sha256Hex(csv),
    paidRowCount: rows.filter((r) => r.payout_tx_hash !== null).length,
  };
}
