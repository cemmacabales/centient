import prisma from "@/lib/prisma";

export interface MarkResult {
  /** Accounts found and not yet marked, with their non-gold judgment count. */
  pending: { walletAddress: string | null; judgments: number }[];
  alreadyMarked: number;
  /** Addresses no account has. */
  unknown: string[];
  /** Accounts written; 0 on a dry run. */
  marked: number;
}

/** Wallet addresses from lines of text: one per line, blank lines and # comments ignored, no repeats. */
export function parseAddresses(lines: readonly string[]): string[] {
  return [...new Set(lines.map((l) => l.replace(/#.*/, "").trim()).filter(Boolean))];
}

/** Mark the accounts with these wallets as test accounts. Writes only with `apply`. */
export async function markTestAccounts(addresses: readonly string[], apply: boolean): Promise<MarkResult> {
  const found = await prisma.user.findMany({
    where: { walletAddress: { in: [...addresses], mode: "insensitive" } },
    select: {
      id: true,
      walletAddress: true,
      isTestAccount: true,
      _count: { select: { submissions: { where: { isGoldCheck: false } } } },
    },
    orderBy: { createdAt: "asc" },
  });
  const known = new Set(found.map((u) => u.walletAddress?.toLowerCase()));
  const pending = found.filter((u) => !u.isTestAccount);
  const marked = apply
    ? (await prisma.user.updateMany({ where: { id: { in: pending.map((u) => u.id) } }, data: { isTestAccount: true } })).count
    : 0;
  return {
    pending: pending.map((u) => ({ walletAddress: u.walletAddress, judgments: u._count.submissions })),
    alreadyMarked: found.length - pending.length,
    unknown: addresses.filter((a) => !known.has(a.toLowerCase())),
    marked,
  };
}
