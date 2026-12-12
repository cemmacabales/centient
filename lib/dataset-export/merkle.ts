// The export's Merkle root (#258), anchored on-chain through the escrow and
// recomputed by anyone with the file (#264). Pure and dependency-free, so the
// verify script and the co-signer compute it exactly like the app.
//
// Leaves: each JSONL line's UTF-8 bytes without its trailing "\n", in file
// order (a non-empty file must end in "\n"), hashed as SHA-256(0x00 || line). Inner nodes: SHA-256(0x01 || left ||
// right). A level with an odd count carries its last node up unchanged. The
// 0x00/0x01 prefixes keep a leaf from ever passing for an inner node.
import { createHash } from "node:crypto";

/** The file isn't in the canonical encoding (every line, the last included, ends in "\n"). */
export class MalformedExportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MalformedExportError";
  }
}

export class EmptyExportError extends Error {
  constructor() {
    super("an export with no rows has no Merkle root");
    this.name = "EmptyExportError";
  }
}

function sha256(...parts: Uint8Array[]): Buffer {
  const h = createHash("sha256");
  for (const p of parts) h.update(p);
  return h.digest();
}

const LEAF = Uint8Array.of(0x00);
const NODE = Uint8Array.of(0x01);

/**
 * A JSONL file's lines, as leaves: split on "\n", dropping the empty piece
 * after the final newline. The final newline is part of the format, so a
 * file without it is refused rather than given the same root (#264: a
 * byte-exact check).
 */
export function jsonlLines(jsonl: string): string[] {
  if (jsonl === "") return [];
  if (!jsonl.endsWith("\n")) throw new MalformedExportError("the file doesn't end with a newline");
  const lines = jsonl.split("\n");
  lines.pop();
  return lines;
}

export function leafHash(line: string): Buffer {
  return sha256(LEAF, Buffer.from(line, "utf8"));
}

export function merkleRootOfLines(lines: readonly string[]): Buffer {
  if (lines.length === 0) throw new EmptyExportError();
  let level = lines.map(leafHash);
  while (level.length > 1) {
    const next: Buffer[] = [];
    for (let i = 0; i < level.length; i += 2) {
      next.push(i + 1 < level.length ? sha256(NODE, level[i], level[i + 1]) : level[i]);
    }
    level = next;
  }
  return level[0];
}

/** The root of a JSONL export file, 32 bytes. Throws {@link EmptyExportError} for an empty file. */
export function merkleRoot(jsonl: string): Buffer {
  return merkleRootOfLines(jsonlLines(jsonl));
}

export function merkleRootHex(jsonl: string): string {
  return merkleRoot(jsonl).toString("hex");
}
