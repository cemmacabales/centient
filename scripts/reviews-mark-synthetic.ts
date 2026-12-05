// Mark welcome reviews given by automated test accounts as synthetic, so review
// counts and averages leave them out.
//
//   npm run reviews:mark-synthetic -- G…A G…B              (dry run: lists what would change)
//   npm run reviews:mark-synthetic -- --apply G…A G…B      (writes it)
//   cat wallets.txt | npm run reviews:mark-synthetic -- --apply
//
// The test accounts' wallet addresses come as arguments or on stdin, one per line (blank
// lines and # comments are ignored). Only reviews already given are marked; run it again
// after each test day. Marking is one-way and safe to repeat.
import "dotenv/config";
import prisma from "@/lib/prisma";

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return "";
  let data = "";
  for await (const chunk of process.stdin) data += chunk;
  return data;
}

async function main() {
  const args = process.argv.slice(2);
  for (const a of args) if (a.startsWith("-") && a !== "--apply") throw new Error(`unexpected argument "${a}"`);
  const apply = args.includes("--apply");
  const fromArgs = args.filter((a) => !a.startsWith("-"));

  const addresses = [
    ...new Set(
      [...fromArgs, ...(fromArgs.length ? [] : (await readStdin()).split(/\r?\n/))]
        .map((l) => l.replace(/#.*/, "").trim())
        .filter(Boolean),
    ),
  ];
  if (addresses.length === 0) throw new Error("no wallet addresses given (arguments or stdin)");

  const where = {
    walletAddress: { in: addresses, mode: "insensitive" as const },
    reviewAt: { not: null },
    reviewSynthetic: false,
  };
  const pending = await prisma.user.findMany({ where, select: { walletAddress: true, reviewRating: true } });
  for (const u of pending) console.log(`unmarked  ${u.walletAddress}  rating=${u.reviewRating ?? "skipped"}`);

  if (!apply) {
    console.log(`${addresses.length} addresses, ${pending.length} reviews to mark (dry run; pass --apply to write)`);
    return;
  }
  const { count } = await prisma.user.updateMany({ where, data: { reviewSynthetic: true } });
  console.log(`${addresses.length} addresses, ${count} reviews marked synthetic`);
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
