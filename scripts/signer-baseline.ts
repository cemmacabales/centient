// Show or approve the signer baselines the signer monitor checks against (#249).
//
//   npm run signers:baseline                                   (dry run, both accounts)
//   npm run signers:baseline -- --account payout               (dry run, one account)
//   npm run signers:baseline -- --approve --by "Carl" --note "F18 drill: new policy key"
//
// The live set is read through Stellar RPC getLedgerEntries, so the approved
// baseline is exactly what's on the ledger now. A set any single key controls is
// refused. Every approval writes a row to the append-only signer_baseline_approvals
// log. Run it where the web service's env is (railway ssh / railway run).
import "dotenv/config";
import prisma from "@/lib/prisma";
import { approveSignerBaseline, previewSignerBaseline } from "@/lib/signer-baseline-approval";
import { readAccountSigners } from "@/lib/stellar/rpc";
import {
  SIGNER_ROLE_LABEL,
  monitoredAccounts,
  toSignerSet,
  type SignerRole,
  type SignerSet,
} from "@/lib/stellar/signer-monitor";

function option(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i === -1) return undefined;
  const value = args[i + 1];
  if (!value || value.startsWith("--")) throw new Error(`${name} needs a value`);
  return value;
}

function describe(set: SignerSet): string {
  const signers = set.signers.map((s) => `${s.key} (${s.weight})`).join(", ") || "none";
  return `thresholds ${set.low}/${set.med}/${set.high}, master weight ${set.masterWeight}, signers ${signers}`;
}

async function main() {
  const args = process.argv.slice(2);
  const known = new Set(["--approve", "--account", "--by", "--note"]);
  for (const a of args) if (a.startsWith("--") && !known.has(a)) throw new Error(`unexpected argument "${a}"`);
  const approve = args.includes("--approve");
  const only = option(args, "--account");
  if (only && only !== "payout" && only !== "cold_reserve") {
    throw new Error('--account must be "payout" or "cold_reserve"');
  }
  const by = option(args, "--by");
  const note = option(args, "--note");
  if (approve && !by) throw new Error('--approve needs --by "<who approves>"');

  const accounts = monitoredAccounts().filter((a) => !only || a.role === (only as SignerRole));
  for (const { role, account, invalid } of accounts) {
    const label = SIGNER_ROLE_LABEL[role];
    if (invalid) throw new Error(`${label}: the account setting is not a valid G… address`);
    if (!account) {
      console.log(`${label}: not configured, skipped`);
      continue;
    }
    const live = await readAccountSigners(account);
    if (!live) throw new Error(`${label} ${account} was not found on the ledger`);
    const current = toSignerSet(live);
    const preview = await previewSignerBaseline(account, current);

    console.log(`\n${label} ${account} (ledger ${live.latestLedger})`);
    console.log(`  live     : ${describe(current)}`);
    console.log(`  baseline : ${preview.baseline ? describe(preview.baseline) : "none approved"}`);
    if (preview.differences.length) console.log(`  changes  : ${preview.differences.join("; ")}`);
    if (preview.weak.length) console.log(`  REFUSED  : ${preview.weak.join("; ")}`);

    if (!approve) continue;
    const result = await approveSignerBaseline({ role, account, current, approvedBy: by!, note });
    if (result.status === "refused") throw new Error(`${label}: refused: ${result.reasons.join("; ")}`);
    console.log(
      result.status === "unchanged"
        ? "  unchanged: the baseline already matches the ledger"
        : `  APPROVED by ${by}${result.first ? " (first baseline)" : ""}`,
    );
  }
  if (!approve) console.log("\n(dry run; pass --approve --by \"<name>\" to approve the live sets)");
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
