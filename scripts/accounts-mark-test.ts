// Mark automated and team test accounts, so dataset exports and the quality
// report leave their judgments out.
//
//   npm run accounts:mark-test -- G…A G…B              (dry run: lists what would change)
//   npm run accounts:mark-test -- --apply G…A G…B      (writes it)
//   cat wallets.txt | npm run accounts:mark-test -- --apply
//
// Wallet addresses come as arguments or on stdin, one per line (blank lines and
// # comments are ignored). Safe to repeat. Export versions that already exist
// keep their bytes; create a new version after marking.
import "dotenv/config";
import prisma from "@/lib/prisma";
import { markTestAccounts, parseAddresses } from "@/lib/mark-test-accounts";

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
  const addresses = parseAddresses(fromArgs.length ? fromArgs : (await readStdin()).split(/\r?\n/));
  if (addresses.length === 0) throw new Error("no wallet addresses given (arguments or stdin)");

  const r = await markTestAccounts(addresses, apply);
  for (const u of r.pending) console.log(`${apply ? "marked" : "unmarked"}  ${u.walletAddress}  judgments=${u.judgments}`);
  for (const a of r.unknown) console.log(`no account  ${a}`);
  console.log(
    `${addresses.length} addresses: ${apply ? `${r.marked} marked` : `${r.pending.length} to mark`}, ` +
      `${r.alreadyMarked} already marked, ${r.unknown.length} without an account` +
      (apply ? "" : " (dry run; pass --apply to write)"),
  );
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
