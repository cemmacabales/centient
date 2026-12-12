import { describe, it, expect, beforeEach } from "vitest";
import { markTestAccounts, parseAddresses } from "@/lib/mark-test-accounts";
import { prisma, truncateAll } from "@/tests/helpers/db";
import { createUser } from "@/tests/helpers/factories";

beforeEach(truncateAll);

describe("parseAddresses", () => {
  it("drops blanks, comments and repeats", () => {
    expect(parseAddresses(["GA # bot 1", "", "# note", " GB ", "GA"])).toEqual(["GA", "GB"]);
  });
});

describe("markTestAccounts", () => {
  const marked = async () =>
    (await prisma.user.findMany({ where: { isTestAccount: true } })).map((u) => u.walletAddress);

  it("writes nothing on a dry run", async () => {
    const a = await createUser();
    const r = await markTestAccounts([a.walletAddress], false);
    expect(r).toEqual({ pending: [{ walletAddress: a.walletAddress, judgments: 0 }], alreadyMarked: 0, unknown: [], marked: 0 });
    expect(await marked()).toEqual([]);
  });

  it("marks only the given accounts, reports unknown addresses, and is safe to repeat", async () => {
    const a = await createUser();
    await createUser();
    expect(await markTestAccounts([a.walletAddress, "GNOBODY"], true)).toMatchObject({ marked: 1, unknown: ["GNOBODY"] });
    expect(await marked()).toEqual([a.walletAddress]);
    expect(await markTestAccounts([a.walletAddress], true)).toMatchObject({ pending: [], alreadyMarked: 1, marked: 0 });
  });
});
