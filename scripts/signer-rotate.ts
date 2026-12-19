// Rotate a co-signer of the payout account (or the cold reserve) with one
// two-signature set-options transaction, prepared for offline signing (#265).
//
//   1. prepare (online, no secrets):
//      npx tsx scripts/signer-rotate.ts prepare --new G…NEW --fee-source G…FEE \
//        [--account payout|cold_reserve] [--old G…OLD] [--out rotation.xdr]
//   2. sign (can be offline; once per key: the fee account and two current signers):
//      npx tsx scripts/signer-rotate.ts sign --in rotation.xdr
//      (asks for the secret on the terminal, hidden; never pass it as an argument)
//   3. submit (online):
//      npx tsx scripts/signer-rotate.ts submit --in rotation.xdr
//
// `--old` defaults to the role's policy signer (STELLAR_POLICY_SIGNER_PUBLIC or
// STELLAR_COLD_POLICY_SIGNER_PUBLIC). The file holds the envelope and the plan;
// `sign` and `submit` print what's in it before they do anything.
// Runbook: docs/signer-rotation.md.
import { readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { Keypair, TransactionBuilder, type Transaction } from "@stellar/stellar-sdk";
import { horizonUrl, networkPassphrase, server, explorerUrl } from "@/lib/stellar/config";
import {
  buildRotationTx,
  envelopeProblems,
  rotationProblems,
  signRotationTx,
  signatureReport,
  summarizeRotationTx,
  type CurrentSigners,
  type RotationPlan,
} from "@/lib/stellar/signer-rotation";
import { readAccountSigners } from "@/lib/stellar/rpc";

type Role = "payout" | "cold_reserve";
const ACCOUNT_ENV: Record<Role, string> = { payout: "STELLAR_PLATFORM_ACCOUNT", cold_reserve: "STELLAR_COLD_RESERVE_ACCOUNT" };
const POLICY_ENV: Record<Role, string> = { payout: "STELLAR_POLICY_SIGNER_PUBLIC", cold_reserve: "STELLAR_COLD_POLICY_SIGNER_PUBLIC" };

interface RotationFile {
  network: string;
  plan: RotationPlan;
  envelope: string;
}

function option(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i === -1) return undefined;
  const value = args[i + 1];
  if (!value || value.startsWith("--")) throw new Error(`${name} needs a value`);
  return value;
}

async function currentSigners(account: string): Promise<CurrentSigners> {
  const live = await readAccountSigners(account);
  if (!live) throw new Error(`${account} was not found on the ledger`);
  return { masterWeight: live.masterWeight, high: live.high, signers: live.signers };
}

function load(path: string): { file: RotationFile; tx: Transaction } {
  const file = JSON.parse(readFileSync(path, "utf8")) as RotationFile;
  if (file.network !== networkPassphrase()) throw new Error("this rotation file is for a different network");
  const tx = TransactionBuilder.fromXDR(file.envelope, file.network) as Transaction;
  return { file, tx };
}

function show(tx: Transaction, plan: RotationPlan) {
  const s = summarizeRotationTx(tx);
  console.log(`tx hash      ${s.hash}`);
  console.log(`fee account  ${s.feeAccount} (sequence ${s.sequence})`);
  console.log(`valid until  ${s.maxTime === "none" ? "no limit" : new Date(Number(s.maxTime) * 1000).toISOString()}`);
  for (const op of s.operations) {
    console.log(`  set-options on ${op.source}: signer ${op.signer} → weight ${op.weight}`);
  }
  const problems = envelopeProblems(tx, plan);
  if (problems.length) throw new Error(`refusing this envelope: ${problems.join("; ")}`);
}

function askHidden(prompt: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    const write = (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput;
    (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = (s: string) => {
      if (s.startsWith(prompt)) write.call(rl, prompt);
    };
    rl.question(prompt, (answer) => {
      rl.close();
      process.stdout.write("\n");
      resolve(answer.trim());
    });
  });
}

async function prepare(args: string[]) {
  const role = (option(args, "--account") ?? "payout") as Role;
  if (!(role in ACCOUNT_ENV)) throw new Error('--account must be "payout" or "cold_reserve"');
  const account = process.env[ACCOUNT_ENV[role]]?.trim() ?? "";
  const plan: RotationPlan = {
    account,
    oldKey: option(args, "--old") ?? process.env[POLICY_ENV[role]]?.trim() ?? "",
    newKey: option(args, "--new") ?? "",
  };
  const feeSource = option(args, "--fee-source");
  if (!feeSource) throw new Error("--fee-source G… is required (a funded account that isn't the multisig account)");
  const out = option(args, "--out") ?? "rotation.json";

  const problems = rotationProblems(plan, await currentSigners(account));
  if (problems.length) throw new Error(`can't prepare: ${problems.join("; ")}`);
  const feeAccount = await server().loadAccount(feeSource);
  const tx = buildRotationTx({ feeAccount, plan, networkPassphrase: networkPassphrase() });
  show(tx, plan);
  const file: RotationFile = { network: networkPassphrase(), plan, envelope: tx.toXDR() };
  writeFileSync(out, JSON.stringify(file, null, 2) + "\n");
  console.log(`\nwrote ${out}. Next: sign it with the fee account's key and two current signers.`);
}

async function sign(args: string[]) {
  const path = option(args, "--in") ?? "rotation.json";
  const { file, tx } = load(path);
  show(tx, file.plan);
  // Offline signing can't read the ledger, so the allowed keys come from the plan's
  // account, its two known co-signer settings and the fee account. `submit` checks
  // the signatures against the live signer set.
  const allowed = [tx.source, file.plan.account, file.plan.oldKey, ...(option(args, "--signer") ? [option(args, "--signer")!] : [])];
  for (const env of ["STELLAR_OPS_SIGNER_PUBLIC", "STELLAR_POLICY_SIGNER_PUBLIC", "STELLAR_COLD_OPS_SIGNER_PUBLIC", "STELLAR_COLD_POLICY_SIGNER_PUBLIC"]) {
    const key = process.env[env]?.trim();
    if (key) allowed.push(key);
  }
  const secret = await askHidden("secret key (S…): ");
  const keypair = Keypair.fromSecret(secret);
  signRotationTx(tx, keypair, allowed);
  writeFileSync(path, JSON.stringify({ ...file, envelope: tx.toXDR() }, null, 2) + "\n");
  console.log(`signed by ${keypair.publicKey()}; ${tx.signatures.length} signature(s) on the envelope.`);
}

async function submit(args: string[]) {
  const path = option(args, "--in") ?? "rotation.json";
  const { file, tx } = load(path);
  show(tx, file.plan);
  const report = signatureReport(tx, file.plan, await currentSigners(file.plan.account));
  console.log(
    `fee account signed: ${report.feeSigned ? "yes" : "NO"}; multisig weight ${report.multisigWeight} of ${report.high} needed (${report.multisigSigners.join(", ") || "none"})`,
  );
  if (!report.ready) throw new Error("not enough signatures yet: nothing submitted");
  const res = await server().submitTransaction(tx);
  console.log(`\nSUBMITTED ${res.hash} at ledger ${res.ledger}`);
  console.log(`${explorerUrl()}/tx/${res.hash}`);
  const after = await currentSigners(file.plan.account);
  const ok =
    after.signers.some((s) => s.key === file.plan.newKey && s.weight === 1) &&
    !after.signers.some((s) => s.key === file.plan.oldKey && s.weight > 0);
  console.log(ok ? "verified through RPC: new key active, old key removed" : "WARNING: RPC doesn't show the new set yet; re-check");
  console.log("Next: update the co-signer's secret, then approve the new baseline (npm run signers:baseline -- --approve).");
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === "prepare") return prepare(args);
  if (command === "sign") return sign(args);
  if (command === "submit") return submit(args);
  throw new Error(`usage: signer-rotate.ts prepare|sign|submit … (horizon ${horizonUrl()})`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
