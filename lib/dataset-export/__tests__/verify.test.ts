import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { merkleRootHex } from "../merkle";
import { describeOutcome, EXIT_CODE, verifyExport } from "../verify";

const file = '{"judgment_id":"j1","payout_tx_hash":null}\n{"judgment_id":"j2","payout_tx_hash":"aa"}\n';
const anchored = merkleRootHex(file);

describe("verifyExport (#264)", () => {
  it("prints a match for the anchored export and exits 0", async () => {
    const o = await verifyExport(file, async () => anchored);
    expect(o).toEqual({ status: "match", rows: 2, root: anchored });
    expect(describeOutcome(o)).toMatch(/^MATCH/);
    expect(EXIT_CODE[o.status]).toBe(0);
  });

  it("a one-byte change prints a mismatch and exits non-zero", async () => {
    const tampered = file.replace('"j2"', '"j3"');
    expect(tampered.length).toBe(file.length);
    const o = await verifyExport(tampered, async () => anchored);
    expect(o.status).toBe("mismatch");
    expect(describeOutcome(o)).toMatch(/^MISMATCH/);
    expect(EXIT_CODE[o.status]).not.toBe(0);
  });

  it("a file missing its final newline is a mismatch, not the same root", async () => {
    const o = await verifyExport(file.slice(0, -1), async () => anchored);
    expect(o.status).toBe("malformed");
    expect(describeOutcome(o)).toMatch(/^MISMATCH/);
    expect(EXIT_CODE[o.status]).toBe(1);
  });

  it("reports a file nothing is anchored for, and an empty file, as failures", async () => {
    const none = await verifyExport(file, async () => null);
    expect(none.status).toBe("not_anchored");
    expect(EXIT_CODE[none.status]).not.toBe(0);
    const empty = await verifyExport("", async () => anchored);
    expect(empty.status).toBe("empty");
    expect(EXIT_CODE[empty.status]).not.toBe(0);
  });

  it("the script needs no Centient secret: it reads no environment and imports only the SDK, node and the export lib", () => {
    for (const rel of ["scripts/export-verify.ts", "lib/dataset-export/verify.ts", "lib/dataset-export/merkle.ts"]) {
      const src = readFileSync(path.resolve(__dirname, "../../..", rel), "utf8");
      expect(src, rel).not.toMatch(/process\.env/);
      const imports = [...src.matchAll(/from "([^"]+)"/g)].map((m) => m[1]);
      for (const spec of imports) expect(spec, `${rel} imports ${spec}`).toMatch(/^(node:|@stellar\/stellar-sdk$|\.\.?\/)/);
    }
  });
});
