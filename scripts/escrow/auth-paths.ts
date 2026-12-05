// M2-T1 (#250): the escrow's authorization paths, run on Stellar testnet.
//
//   ESCROW_FUNDER_SECRET=$(stellar keys show centient-partner-test) \
//     npm run escrow:auth-paths [-- --log path/to/log.md]
//
// The Rust suite (contracts/escrow/src/test_auth.rs) proves who may call each
// entry point. What it can't show is the payout account's 2-of-3 threshold,
// which the network checks against the classic account's signers. So this
// script makes a throwaway 2-of-3 admin account, deploys a fresh escrow for it
// with scripts/escrow/deploy.sh, and checks on testnet:
//
//   - queue_release, refund and anchor: refused with one signature (both as
//     the transaction source and as a signed auth entry), refused when the
//     wrong key signs, accepted with two signatures
//   - queue_release above the cap, above the balance, or twice: refused
//   - execute_release before 24 h: refused; after a reclaim: pays nothing
//   - reclaim: the funder alone, no Centient key
//   - refund: pays only the recorded funder
//   - the settings are unchanged and there is no upgrade function
//
// Every check prints a line and the run ends with a Markdown log (D1's
// "Rejections" evidence). Testnet only (D-7). The funder is a partner test
// wallet that needs ~0.35 testnet USDC; every unit of it comes back.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import {
  Account,
  Address,
  BASE_FEE,
  contract,
  Contract,
  hash,
  Keypair,
  nativeToScVal,
  Operation,
  rpc,
  scValToNative,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import { explorerUrl, networkPassphrase, stellarNetwork, usdcToUnits, unitsToUsdcString } from "@/lib/stellar/config";
import { contractErrorCode, contractErrorName, fundCampaign, usdcSacId } from "@/lib/stellar/escrow";
import { createRpcTransport, rpcUrl } from "@/lib/stellar/rpc";

const HORIZON = "https://horizon-testnet.stellar.org";
const FRIENDBOT = "https://friendbot.stellar.org";

const log: string[] = [];
let failures = 0;

function line(text: string) {
  console.log(text);
  log.push(text);
}

function pass(kind: "REFUSED" | "ACCEPTED", what: string, detail: string) {
  line(`✓ ${kind.padEnd(8)} ${what} — ${detail}`);
}

function fail(what: string, detail: string) {
  failures += 1;
  line(`✗ FAILED   ${what} — ${detail}`);
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const server = createRpcTransport(rpcUrl(), 30_000);
const passphrase = networkPassphrase();

async function friendbot(account: string) {
  const res = await fetch(`${FRIENDBOT}/?addr=${account}`);
  if (!res.ok && res.status !== 400) throw new Error(`friendbot ${res.status} for ${account}`);
}

/** A throwaway admin: master + two more keys, weight 1 each, every threshold 2. */
async function makeTwoOfThreeAdmin() {
  const master = Keypair.random();
  const second = Keypair.random();
  const third = Keypair.random();
  await friendbot(master.publicKey());
  const account = await server.getAccount(master.publicKey());
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: passphrase })
    .addOperation(Operation.setOptions({ signer: { ed25519PublicKey: second.publicKey(), weight: 1 } }))
    .addOperation(Operation.setOptions({ signer: { ed25519PublicKey: third.publicKey(), weight: 1 } }))
    .addOperation(
      Operation.setOptions({ masterWeight: 1, lowThreshold: 2, medThreshold: 2, highThreshold: 2 }),
    )
    .setTimeout(60)
    .build();
  tx.sign(master);
  await sendAndWait(tx);
  const horizon = await (await fetch(`${HORIZON}/accounts/${master.publicKey()}`)).json();
  return { address: master.publicKey(), keys: [master, second, third], thresholds: horizon.thresholds, signers: horizon.signers };
}

type Sent = { ok: true; hash: string; ledger: number; returnValue?: xdr.ScVal } | { ok: false; reason: string; hash?: string };

async function sendAndWait(tx: ReturnType<TransactionBuilder["build"]>): Promise<Sent> {
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR") {
    const code = sent.errorResult?.result().switch().name ?? "ERROR";
    return { ok: false, reason: `network rejected the transaction: ${code}`, hash: sent.hash };
  }
  for (let i = 0; i < 30; i += 1) {
    const got = await server.getTransaction(sent.hash);
    if (got.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      return { ok: true, hash: sent.hash, ledger: got.ledger, returnValue: got.returnValue };
    }
    if (got.status === rpc.Api.GetTransactionStatus.FAILED) {
      const why = (got.diagnosticEventsXdr ?? [])
        .map((e) => e.toXDR("base64"))
        .some((b) => Buffer.from(b, "base64").includes(Buffer.from("require_auth")))
        ? " (an authorization it needed was missing)"
        : "";
      return { ok: false, reason: `failed on-chain: ${got.resultXdr.result().switch().name}${why}`, hash: sent.hash };
    }
    await new Promise((r) => setTimeout(r, 1_000));
  }
  return { ok: false, reason: "not confirmed in 30 s", hash: sent.hash };
}

function describeSimError(error: string): string {
  const code = contractErrorCode(error);
  if (code !== undefined) return `Error(Contract, #${code}) ${contractErrorName(code) ?? ""}`.trim();
  const auth = error.match(/Error\((Auth|Context), [A-Za-z]+\)/);
  return auth ? auth[0] : error.split("\n")[0].slice(0, 160);
}

let escrow: Contract;

/**
 * Call the escrow with the transaction's own source as the authorizer
 * (source-account credentials). The transaction is signed by `signers`, so the
 * network checks their weight against the source account's threshold.
 */
async function callAsSource(source: string, signers: Keypair[], fn: string, args: xdr.ScVal[]): Promise<Sent> {
  const account = await server.getAccount(source);
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: passphrase })
    .addOperation(escrow.call(fn, ...args))
    .setTimeout(60)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) return { ok: false, reason: `simulation refused: ${describeSimError(sim.error)}` };
  const prepared = rpc.assembleTransaction(tx, sim).build();
  for (const k of signers) prepared.sign(k);
  return sendAndWait(prepared);
}

/** Sign an address-credentials auth entry with several keys (sorted by key, as the host requires). */
function signEntry(entry: xdr.SorobanAuthorizationEntry, keys: Keypair[], validUntil: number) {
  const signed = xdr.SorobanAuthorizationEntry.fromXDR(entry.toXDR());
  const creds = signed.credentials().address();
  creds.signatureExpirationLedger(validUntil);
  const preimage = xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
    new xdr.HashIdPreimageSorobanAuthorization({
      networkId: hash(Buffer.from(passphrase)),
      nonce: creds.nonce(),
      signatureExpirationLedger: validUntil,
      invocation: signed.rootInvocation(),
    }),
  );
  const payload = hash(preimage.toXDR());
  const sigs = keys
    .map((k) => ({ pk: k.rawPublicKey(), sig: k.sign(payload) }))
    .sort((a, b) => Buffer.compare(a.pk, b.pk));
  creds.signature(
    xdr.ScVal.scvVec(
      sigs.map((s) =>
        xdr.ScVal.scvMap([
          new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("public_key"), val: xdr.ScVal.scvBytes(s.pk) }),
          new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("signature"), val: xdr.ScVal.scvBytes(s.sig) }),
        ]),
      ),
    ),
  );
  return signed;
}

/**
 * Call the escrow from a separate fee payer, with `authorizer`'s authorization
 * as a signed auth entry carrying `keys`' signatures. The network checks them
 * against the authorizer account's signers and threshold.
 */
async function callWithAuthEntry(
  feePayer: Keypair,
  authorizer: string,
  keys: Keypair[],
  fn: string,
  args: xdr.ScVal[],
): Promise<Sent> {
  const account = await server.getAccount(feePayer.publicKey());
  const op = escrow.call(fn, ...args);
  const build = (auth?: xdr.SorobanAuthorizationEntry[]) =>
    new TransactionBuilder(new Account(account.accountId(), account.sequenceNumber()), {
      fee: BASE_FEE,
      networkPassphrase: passphrase,
    })
      .addOperation(
        auth
          ? Operation.invokeHostFunction({ func: op.body().invokeHostFunctionOp().hostFunction(), auth })
          : op,
      )
      .setTimeout(60)
      .build();

  const recorded = await server.simulateTransaction(build());
  if (rpc.Api.isSimulationError(recorded)) {
    return { ok: false, reason: `simulation refused: ${describeSimError(recorded.error)}` };
  }
  const validUntil = recorded.latestLedger + 100;
  const auth = (recorded.result?.auth ?? []).map((entry) => {
    const creds = entry.credentials();
    if (creds.switch().name !== "sorobanCredentialsAddress") return entry;
    const who = Address.fromScAddress(creds.address().address()).toString();
    return who === authorizer ? signEntry(entry, keys, validUntil) : entry;
  });

  const enforced = await server.simulateTransaction(build(auth), undefined, "enforce");
  if (rpc.Api.isSimulationError(enforced)) {
    return { ok: false, reason: `refused under enforced auth: ${describeSimError(enforced.error)}` };
  }
  const prepared = rpc.assembleTransaction(build(auth), enforced).build();
  prepared.sign(feePayer);
  return sendAndWait(prepared);
}

async function simulateRead(fn: string, args: xdr.ScVal[], source: string): Promise<{ ok: true; value: unknown } | { ok: false; reason: string }> {
  const account = await server.getAccount(source);
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: passphrase })
    .addOperation(escrow.call(fn, ...args))
    .setTimeout(60)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) return { ok: false, reason: describeSimError(sim.error) };
  return { ok: true, value: sim.result ? scValToNative(sim.result.retval) : undefined };
}

async function sacBalance(of: string, source: string): Promise<bigint> {
  const sac = new Contract(usdcSacId());
  const account = await server.getAccount(source);
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: passphrase })
    .addOperation(sac.call("balance", new Address(of).toScVal()))
    .setTimeout(60)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    // A classic account with no USDC trustline can't hold USDC at all.
    if (/trustline|#13/i.test(sim.error)) return 0n;
    throw new Error(`balance(${of}) failed: ${describeSimError(sim.error)}`);
  }
  if (!sim.result) throw new Error(`balance(${of}) returned nothing`);
  return BigInt(scValToNative(sim.result.retval));
}

const str = (s: string) => nativeToScVal(s, { type: "string" });
const i128 = (n: bigint) => nativeToScVal(n, { type: "i128" });

function txLink(h?: string) {
  return h ? `[${h.slice(0, 8)}…](${explorerUrl()}/tx/${h})` : "no tx";
}

async function expectRefused(what: string, run: () => Promise<Sent>, want?: RegExp) {
  const r = await run();
  if (r.ok) return fail(what, `was accepted (${txLink(r.hash)})`);
  if (want && !want.test(r.reason)) return fail(what, `refused for the wrong reason: ${r.reason}`);
  pass("REFUSED", what, r.hash ? `${r.reason} (${txLink(r.hash)})` : r.reason);
}

async function expectAccepted(what: string, run: () => Promise<Sent>): Promise<Sent> {
  const r = await run();
  if (!r.ok) fail(what, r.reason);
  else pass("ACCEPTED", what, `${txLink(r.hash)}, ledger ${r.ledger}`);
  return r;
}

async function main() {
  if (stellarNetwork() !== "testnet") throw new Error("the auth-path run is testnet only (D-7)");
  const secret = process.env.ESCROW_FUNDER_SECRET?.trim();
  if (!secret) throw new Error("set ESCROW_FUNDER_SECRET to a partner test wallet's secret");
  const funder = Keypair.fromSecret(secret);

  line(`# Escrow authorization paths on testnet (#250)`);
  line(``);
  line(`Run ${new Date().toISOString()}, git ${execFileSync("git", ["rev-parse", "--short", "HEAD"]).toString().trim()}.`);
  line(``);

  // ---- a throwaway 2-of-3 admin and a fresh escrow for it -------------------------
  const admin = await makeTwoOfThreeAdmin();
  const [k1, k2, k3] = admin.keys;
  const feePayer = Keypair.random();
  await friendbot(feePayer.publicKey());
  line(`- Admin (2-of-3 test account): \`${admin.address}\`, thresholds ${JSON.stringify(admin.thresholds)}, ${admin.signers.length} signers of weight 1`);

  const deployOut = execFileSync("scripts/escrow/deploy.sh", [], {
    env: { ...process.env, ESCROW_ADMIN: admin.address, ESCROW_PAYOUT: admin.address, ESCROW_DEPLOYER: "centient-escrow-deployer" },
    stdio: ["ignore", "pipe", "inherit"],
  })
    .toString()
    .trim()
    .split("\n");
  const contractId = deployOut[deployOut.length - 1];
  escrow = new Contract(contractId);
  line(`- Escrow (fresh test deployment, same wasm as live): \`${contractId}\``);
  line(`- Funder (partner test wallet): \`${funder.publicKey()}\``);
  line(``);

  const env = { ...process.env, ESCROW_CONTRACT_ID: contractId };
  const { signTransaction } = contract.basicNodeSigner(funder, passphrase);
  const a = randomUUID();
  const b = randomUUID();
  const funderBefore = await sacBalance(funder.publicKey(), feePayer.publicKey());

  await fundCampaign({ campaign: a, funder: funder.publicKey(), amount: usdcToUnits("0.3"), trancheCap: usdcToUnits("0.1"), signTransaction, env });
  await fundCampaign({ campaign: b, funder: funder.publicKey(), amount: usdcToUnits("0.05"), trancheCap: usdcToUnits("0.1"), signTransaction, env });
  line(`Campaign A \`${a}\`: 0.3 USDC funded, cap 0.1. Campaign B \`${b}\`: 0.05 USDC funded, cap 0.1.`);
  line(``);

  const tenth = usdcToUnits("0.1");
  const exportId = randomUUID();
  const rootBytes = xdr.ScVal.scvBytes(hash(Buffer.from(`centient #250 ${exportId}`)));

  // ---- queue_release ---------------------------------------------------------------
  line(`## queue_release`);
  await expectRefused("one signature, admin as transaction source", () => callAsSource(admin.address, [k1], "queue_release", [str(a), i128(tenth)]), /txBadAuth/);
  for (const [name, keys] of [["one signature (master)", [k1]], ["one signature (second key)", [k2]], ["one signature (third key)", [k3]]] as const) {
    await expectRefused(`${name}, signed auth entry`, () => callWithAuthEntry(feePayer, admin.address, [...keys], "queue_release", [str(a), i128(tenth)]), /Auth|Context|txBadAuth|failed on-chain/);
  }
  await expectRefused("wrong signer (the funder signs for the admin)", () => callWithAuthEntry(feePayer, admin.address, [funder], "queue_release", [str(a), i128(tenth)]), /Auth|Context|failed on-chain/);
  await expectRefused("above the funder's cap (0.1 + 1 unit), two signatures", () => callAsSource(admin.address, [k1, k2], "queue_release", [str(a), i128(tenth + 1n)]), /AboveTrancheCap/);
  await expectRefused("above the balance (campaign B holds 0.05, cap 0.1), two signatures", () => callAsSource(admin.address, [k1, k2], "queue_release", [str(b), i128(tenth)]), /AboveBalance/);
  await expectAccepted("two signatures, signed auth entry (second + third key)", () => callWithAuthEntry(feePayer, admin.address, [k2, k3], "queue_release", [str(a), i128(tenth)]));
  await expectRefused("a second tranche the same day, two signatures", () => callAsSource(admin.address, [k1, k2], "queue_release", [str(a), i128(1n)]), /ReleasePending/);
  line(``);

  // ---- execute_release -------------------------------------------------------------
  line(`## execute_release`);
  await expectRefused("before 24 h (anyone may call; here the fee payer)", () => callAsSource(feePayer.publicKey(), [feePayer], "execute_release", [str(a)]), /StillLocked/);
  line(``);

  // ---- anchor ----------------------------------------------------------------------
  line(`## anchor`);
  await expectRefused("one signature, admin as transaction source", () => callAsSource(admin.address, [k3], "anchor", [str(a), str(exportId), rootBytes]), /txBadAuth/);
  await expectRefused("one signature, signed auth entry", () => callWithAuthEntry(feePayer, admin.address, [k2], "anchor", [str(a), str(exportId), rootBytes]), /Auth|Context|failed on-chain/);
  await expectRefused("wrong signer (the funder)", () => callAsSource(funder.publicKey(), [funder], "anchor", [str(a), str(exportId), rootBytes]), /failed on-chain|Auth|Context/);
  await expectAccepted("two signatures, admin as transaction source (master + third key)", () => callAsSource(admin.address, [k1, k3], "anchor", [str(a), str(exportId), rootBytes]));
  line(``);

  // ---- reclaim ---------------------------------------------------------------------
  line(`## reclaim`);
  await expectRefused("by the admin with two signatures (only the funder may reclaim)", () => callAsSource(admin.address, [k1, k2], "reclaim", [str(a)]), /failed on-chain|Auth|Context/);
  const reclaimed = await expectAccepted("by the funder alone, one signature, no Centient key", () => callAsSource(funder.publicKey(), [funder], "reclaim", [str(a)]));
  if (reclaimed.ok && reclaimed.returnValue) line(`  returned ${unitsToUsdcString(BigInt(scValToNative(reclaimed.returnValue)))} USDC to the funder; the queued 0.1 tranche was cancelled`);
  await expectRefused("execute_release after the reclaim", () => callAsSource(feePayer.publicKey(), [feePayer], "execute_release", [str(a)]), /NothingQueued/);
  await expectRefused("queue_release on the reclaimed campaign, two signatures", () => callAsSource(admin.address, [k1, k2], "queue_release", [str(a), i128(1n)]), /CampaignClosed/);
  line(``);

  // ---- refund ----------------------------------------------------------------------
  line(`## refund`);
  await expectRefused("one signature, admin as transaction source", () => callAsSource(admin.address, [k2], "refund", [str(b)]), /txBadAuth/);
  await expectRefused("one signature, signed auth entry", () => callWithAuthEntry(feePayer, admin.address, [k1], "refund", [str(b)]), /Auth|Context|failed on-chain/);
  await expectRefused("wrong signer (the funder)", () => callAsSource(funder.publicKey(), [funder], "refund", [str(b)]), /failed on-chain|Auth|Context/);
  const adminBefore = await sacBalance(admin.address, feePayer.publicKey());
  await expectAccepted("two signatures, admin as transaction source (second + third key)", () => callAsSource(admin.address, [k2, k3], "refund", [str(b)]));
  line(``);

  // ---- money and settings ----------------------------------------------------------
  line(`## Where the money went`);
  const funderAfter = await sacBalance(funder.publicKey(), feePayer.publicKey());
  const escrowAfter = await sacBalance(contractId, feePayer.publicKey());
  const adminAfter = await sacBalance(admin.address, feePayer.publicKey());
  const check = (what: string, ok: boolean, detail: string) => (ok ? pass("ACCEPTED", what, detail) : fail(what, detail));
  check("the funder got every unit back (refund and reclaim pay only the funder)", funderAfter === funderBefore, `${unitsToUsdcString(funderBefore)} → ${unitsToUsdcString(funderAfter)} USDC`);
  check("the escrow holds nothing", escrowAfter === 0n, `${unitsToUsdcString(escrowAfter)} USDC`);
  check("the admin / payout destination was paid nothing", adminAfter === adminBefore && adminAfter === 0n, `${unitsToUsdcString(adminAfter)} USDC`);
  for (const id of [a, b]) {
    const c = await simulateRead("campaign", [str(id)], feePayer.publicKey());
    if (c.ok) {
      const v = c.value as { released: bigint; closed: boolean };
      check(`campaign ${id.slice(0, 8)}… released nothing and is closed`, BigInt(v.released) === 0n && v.closed, `released ${v.released}, closed ${v.closed}`);
    } else fail(`campaign ${id}`, c.reason);
  }
  line(``);

  line(`## Settings`);
  try {
    execFileSync("scripts/escrow/deploy.sh", ["--verify", contractId], {
      env: { ...process.env, ESCROW_ADMIN: admin.address, ESCROW_PAYOUT: admin.address },
      stdio: ["ignore", "pipe", "pipe"],
    });
    pass("ACCEPTED", "config() unchanged and no upgrade / admin-change function", "deploy.sh --verify ok");
  } catch (error) {
    fail("deploy.sh --verify", String((error as { stderr?: Buffer }).stderr ?? error));
  }

  line(``);
  line(failures === 0 ? `**All checks passed.**` : `**${failures} check(s) failed.**`);
  const out = arg("log");
  if (out) writeFileSync(out, `${log.join("\n")}\n`);
  if (failures > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : error);
  process.exit(1);
});
