import { describe, expect, it } from "vitest";
import {
  buildExport,
  contributorRef,
  CSV_COLUMNS,
  EXPORT_SCHEMA,
  splitFor,
  toCsv,
  type JudgmentInput,
} from "../format";

const EXPLORER = "https://stellar.expert/explorer/testnet";

function judgment(n: number, over: Partial<JudgmentInput> = {}): JudgmentInput {
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    campaignId: "camp-1",
    taskId: `task-${n}`,
    prompt: `Prompt ${n}`,
    responseA: `A ${n}`,
    responseB: `B ${n}`,
    choice: n % 2 ? "A" : "B",
    reason: `reason ${n}`,
    category: null,
    modelA: "m-a",
    modelB: null,
    walletAddress: `G${String(n).padStart(55, "X")}`,
    userId: `user-${n}`,
    tier: null,
    payoutTxHash: null,
    createdAt: new Date(Date.UTC(2026, 11, 1, 0, 0, n)),
    ...over,
  };
}

describe("splitFor", () => {
  it("follows the documented rule on fixed ids", () => {
    // sha256("centient-split-v1:<id>")[0..4] big-endian % 100 → 0–79 train, 80–89 validation, 90–99 test.
    // Computed independently: printf 'centient-split-v1:<id>' | openssl dgst -sha256
    expect(splitFor("judgment-1")).toBe("train"); // 78edd93d → 65
    expect(splitFor("judgment-13")).toBe("validation"); // bd65de5f → 87
    expect(splitFor("judgment-26")).toBe("test"); // 1283c0f1 → 97
  });

  it("puts roughly 80/10/10 of many ids into train/validation/test", () => {
    const counts = { train: 0, validation: 0, test: 0 };
    for (let i = 0; i < 10_000; i++) counts[splitFor(`id-${i}`)]++;
    expect(counts.train).toBeGreaterThan(7700);
    expect(counts.train).toBeLessThan(8300);
    expect(counts.validation).toBeGreaterThan(850);
    expect(counts.test).toBeGreaterThan(850);
  });
});

describe("buildExport", () => {
  it("is byte-identical for the same inputs, whatever order they arrive in", () => {
    const inputs = [1, 2, 3, 4, 5].map((n) => judgment(n, n === 2 ? { payoutTxHash: "ab".repeat(32) } : {}));
    const a = buildExport(inputs, EXPLORER);
    const b = buildExport([...inputs].reverse(), EXPLORER);
    expect(b.jsonl).toBe(a.jsonl);
    expect(b.csv).toBe(a.csv);
    expect(b.jsonlSha256).toBe(a.jsonlSha256);
    expect(b.csvSha256).toBe(a.csvSha256);
    expect(a.jsonl.split("\n")).toHaveLength(6); // 5 lines + the final newline
  });

  it("gives every paid row its tx hash and stellar.expert link, and no other row one", () => {
    const hash = "c0".repeat(32);
    const built = buildExport([judgment(1, { payoutTxHash: hash }), judgment(2)], EXPLORER);
    expect(built.paidRowCount).toBe(1);
    const [paid, unpaid] = built.jsonl.trim().split("\n").map((l) => JSON.parse(l));
    expect(paid.payout_tx_hash).toBe(hash);
    expect(paid.payout_tx_url).toBe(`${EXPLORER}/tx/${hash}`);
    expect(unpaid.payout_tx_hash).toBeNull();
    expect(unpaid.payout_tx_url).toBeNull();
  });

  it("writes keys in the documented order and resolves chosen/rejected from the side", () => {
    const built = buildExport([judgment(1, { choice: "B" })], EXPLORER);
    const row = JSON.parse(built.jsonl);
    expect(Object.keys(row)).toEqual([...CSV_COLUMNS]);
    expect(row.chosen).toBe("B 1");
    expect(row.rejected).toBe("A 1");
    expect(EXPORT_SCHEMA).toBe("centient.export.v2");
  });

  it("quotes CSV fields that need it and leaves nulls empty", () => {
    const csv = toCsv(buildExport([judgment(1, { reason: 'has, comma and "quotes"\nand a newline' })], EXPLORER).rows);
    const [header, line] = csv.split("\n", 2);
    expect(header).toBe(CSV_COLUMNS.join(","));
    expect(line).toContain('"has, comma and ""quotes""');
    expect(csv.endsWith("\n")).toBe(true);
  });

  it("neutralizes formula-leading CSV cells, leaving the JSONL text as written", () => {
    const built = buildExport([judgment(1, { reason: "=HYPERLINK(\"http://x\")", prompt: "-1+2", category: "@cmd" })], EXPLORER);
    const line = built.csv.split("\n")[1];
    expect(line).toContain(`"'=HYPERLINK(""http://x"")"`);
    expect(line).toContain(",'-1+2,");
    expect(line).toContain(",'@cmd,");
    expect(JSON.parse(built.jsonl).reason).toBe('=HYPERLINK("http://x")');
  });

  it("an empty campaign is an empty JSONL file and a header-only CSV", () => {
    const built = buildExport([], EXPLORER);
    expect(built.jsonl).toBe("");
    expect(built.csv).toBe(`${CSV_COLUMNS.join(",")}\n`);
  });
});

describe("contributorRef", () => {
  it("is the wallet when there is one, else a stable pseudonym", () => {
    expect(contributorRef("GABC", "u1")).toBe("GABC");
    expect(contributorRef(null, "u1")).toMatch(/^user:[0-9a-f]{16}$/);
    expect(contributorRef(null, "u1")).toBe(contributorRef(null, "u1"));
    expect(contributorRef(null, "u2")).not.toBe(contributorRef(null, "u1"));
  });
});
