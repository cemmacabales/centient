import { describe, expect, it } from "vitest";
import { EmptyExportError, jsonlLines, MalformedExportError, merkleRootHex } from "../merkle";

// Fixed vectors, computed independently in Python with hashlib:
//   leaf = sha256(b"\x00" + line), node = sha256(b"\x01" + left + right), odd node carried up.
describe("merkleRoot", () => {
  it("matches the fixed vector for one line", () => {
    expect(merkleRootHex('{"a":1}\n')).toBe("c7261463ebd776f4650b6d0fe942d9cc38c925d90f77d440ab6df8d5dd258c5f");
  });

  it("matches the fixed vector for three lines, UTF-8 included", () => {
    expect(merkleRootHex('{"a":1}\n{"b":2}\n{"c":"é"}\n')).toBe(
      "b989741030d6cfbf715e94d4bcad5770b354b4d41653ad7602dca6156b517b31",
    );
  });

  it("matches the fixed vector for five lines (an odd node carried up twice)", () => {
    const jsonl = [0, 1, 2, 3, 4].map((i) => `{"n":${i}}\n`).join("");
    expect(merkleRootHex(jsonl)).toBe("87d50c5ea4b4e9c66a6350dc9cf80c85641a6dc2d4e86fbeeedca752fa4cdb4c");
  });

  it("changes when one byte changes, or when two lines swap", () => {
    const base = '{"a":1}\n{"b":2}\n';
    expect(merkleRootHex('{"a":2}\n{"b":2}\n')).not.toBe(merkleRootHex(base));
    expect(merkleRootHex('{"b":2}\n{"a":1}\n')).not.toBe(merkleRootHex(base));
  });

  it("has no root for an empty export", () => {
    expect(() => merkleRootHex("")).toThrow(EmptyExportError);
  });

  it("splits lines on \\n and requires the final newline", () => {
    expect(jsonlLines("a\nb\n")).toEqual(["a", "b"]);
    expect(jsonlLines("")).toEqual([]);
    expect(() => jsonlLines("a\nb")).toThrow(MalformedExportError);
    expect(() => merkleRootHex('{"a":1}')).toThrow(MalformedExportError);
  });

  it("gives a blank or CRLF line its own leaf, so it changes the root", () => {
    const base = merkleRootHex('{"a":1}\n{"b":2}\n');
    expect(merkleRootHex('{"a":1}\n\n{"b":2}\n')).not.toBe(base);
    expect(merkleRootHex('{"a":1}\r\n{"b":2}\r\n')).not.toBe(base);
  });
});
