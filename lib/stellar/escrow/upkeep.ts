// Contract upkeep (#263, SOW feature 20): the scheduled job that keeps the
// escrow alive and moving.
//
// - **TTL.** Every write extends the entries it touches, but a quiet campaign
//   (or the contract's code) can still drift toward archival. The job reads
//   each entry's TTL through RPC and extends the ones under the threshold:
//   the contract instance, its code, every campaign and every anchored root
//   the index knows. An entry already archived is restored first.
// - **Due tranches.** A queued tranche can be executed by anyone once its 24 h
//   delay has passed. The job executes the due ones and indexes the result,
//   which credits the funded Centient campaign (#253).
// - **Indexer lag.** It alerts when the indexer (#252) has fallen behind.
//
// It signs with ESCROW_UPKEEP_SECRET, a fee-only key: it holds a little XLM,
// no USDC, and is never a payout or reserve signer (lib/stellar/key-custody).
import * as Sentry from "@sentry/nextjs";
import {
  Address,
  BASE_FEE,
  Contract,
  Keypair,
  nativeToScVal,
  Operation,
  rpc,
  SorobanDataBuilder,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import prisma from "@/lib/prisma";
import { sendDedupedDiscordAlert } from "@/lib/health-alert";
import { networkPassphrase } from "@/lib/stellar/config";
import { createEscrowClient, readCampaign, SUBMIT_TIMEOUT_SECONDS, toEscrowError } from "./index";
import { indexEscrowEvents, indexerHealth, type IndexerHealth } from "./indexer";
import { submitWalletCall } from "./wallet-call";

type Env = Readonly<Record<string, string | undefined>>;
export type UpkeepRpc = Pick<
  rpc.Server,
  "getAccount" | "getLedgerEntries" | "getLatestLedger" | "simulateTransaction" | "sendTransaction" | "getTransaction" | "getEvents"
>;

export const LEDGERS_PER_DAY = 17_280;
/** Matches the contract: entries are kept ~30 days out, topped up under ~20. */
export const DEFAULT_MIN_TTL_DAYS = 20;
export const DEFAULT_EXTEND_TO_DAYS = 30;
/** Keys per extend/restore transaction, well inside Soroban's footprint limits. */
const KEYS_PER_TX = 20;
export const RELEASE_DELAY_SECS = 24 * 60 * 60;

export function upkeepKeypair(env: Env = process.env): Keypair | null {
  const secret = env.ESCROW_UPKEEP_SECRET?.trim();
  return secret ? Keypair.fromSecret(secret) : null;
}

// ---- TTL ---------------------------------------------------------------------

function instanceKey(contractId: string): xdr.LedgerKey {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: Address.fromString(contractId).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent(),
    }),
  );
}

/** `DataKey::Campaign(id)` / `DataKey::Anchor(id, export)`, as the contract stores them. */
export function campaignKey(contractId: string, campaign: string): xdr.LedgerKey {
  return dataKey(contractId, [xdr.ScVal.scvSymbol("Campaign"), nativeToScVal(campaign, { type: "string" })]);
}
export function anchorKey(contractId: string, campaign: string, exportId: string): xdr.LedgerKey {
  return dataKey(contractId, [
    xdr.ScVal.scvSymbol("Anchor"),
    nativeToScVal(campaign, { type: "string" }),
    nativeToScVal(exportId, { type: "string" }),
  ]);
}
function dataKey(contractId: string, parts: xdr.ScVal[]): xdr.LedgerKey {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: Address.fromString(contractId).toScAddress(),
      key: xdr.ScVal.scvVec(parts),
      durability: xdr.ContractDataDurability.persistent(),
    }),
  );
}

export interface TtlEntry {
  label: string;
  liveUntil: number | null;
  /** Ledgers left; negative once archived. */
  left: number | null;
}

export interface TtlReport {
  latestLedger: number;
  checked: TtlEntry[];
  extended: string[];
  restored: string[];
  txs: string[];
}

async function sendSoroban(
  server: UpkeepRpc,
  source: Keypair,
  op: xdr.Operation,
  data: xdr.SorobanTransactionData,
  label: string,
): Promise<string> {
  const account = await server.getAccount(source.publicKey());
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: networkPassphrase() })
    .addOperation(op)
    .setSorobanData(data)
    .setTimeout(SUBMIT_TIMEOUT_SECONDS)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw toEscrowError(label, sim.error);
  const prepared = rpc.assembleTransaction(tx, sim).build();
  prepared.sign(source);
  return (await submitWalletCall(prepared, label, server)).hash;
}

/** Every entry the escrow keeps that the index knows of, labelled for the report. */
async function knownKeys(contractId: string, server: UpkeepRpc): Promise<Array<{ label: string; key: xdr.LedgerKey }>> {
  const keys: Array<{ label: string; key: xdr.LedgerKey }> = [{ label: "instance", key: instanceKey(contractId) }];
  const instance = await server.getLedgerEntries(instanceKey(contractId));
  const entry = instance.entries[0];
  if (entry) {
    const executable = entry.val.contractData().val().instance().executable();
    if (executable.switch().name === "contractExecutableWasm") {
      keys.push({ label: "code", key: xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: executable.wasmHash() })) });
    }
  }
  const campaigns = await prisma.escrowCampaignCredit.findMany({ where: { contractId }, select: { campaign: true } });
  for (const c of campaigns) keys.push({ label: `campaign ${c.campaign}`, key: campaignKey(contractId, c.campaign) });
  const anchors = await prisma.escrowEvent.findMany({ where: { contractId, kind: "anchored" }, select: { campaign: true, data: true } });
  for (const a of anchors) {
    const exportId = (a.data as { export?: unknown }).export;
    if (typeof exportId === "string") keys.push({ label: `anchor ${a.campaign}/${exportId}`, key: anchorKey(contractId, a.campaign, exportId) });
  }
  return keys;
}

/**
 * Extend every entry with fewer than `minDays` left out to `extendToDays`,
 * restoring archived ones first. `force` extends everything regardless (used
 * once to prove the path on testnet).
 */
export async function extendEscrowTtls(options: {
  contractId: string;
  rpc: UpkeepRpc;
  source: Keypair;
  minDays?: number;
  extendToDays?: number;
  force?: boolean;
}): Promise<TtlReport> {
  const { contractId, rpc: server, source } = options;
  const minLedgers = (options.minDays ?? DEFAULT_MIN_TTL_DAYS) * LEDGERS_PER_DAY;
  const extendTo = (options.extendToDays ?? DEFAULT_EXTEND_TO_DAYS) * LEDGERS_PER_DAY;
  const keys = await knownKeys(contractId, server);
  const latest = (await server.getLatestLedger()).sequence;
  const report: TtlReport = { latestLedger: latest, checked: [], extended: [], restored: [], txs: [] };

  const found = new Map<string, number>();
  for (let i = 0; i < keys.length; i += 100) {
    const res = await server.getLedgerEntries(...keys.slice(i, i + 100).map((k) => k.key));
    for (const e of res.entries) found.set(e.key.toXDR("base64"), e.liveUntilLedgerSeq ?? 0);
  }

  const toRestore: typeof keys = [];
  const toExtend: typeof keys = [];
  for (const k of keys) {
    const liveUntil = found.get(k.key.toXDR("base64")) ?? null;
    const left = liveUntil === null ? null : liveUntil - latest;
    report.checked.push({ label: k.label, liveUntil, left });
    if (left === null) continue; // not on chain (e.g. a campaign key the index has but the contract never wrote)
    if (left < 0) toRestore.push(k);
    if (left < 0 || options.force || left < minLedgers) toExtend.push(k);
  }

  for (let i = 0; i < toRestore.length; i += KEYS_PER_TX) {
    const batch = toRestore.slice(i, i + KEYS_PER_TX);
    const data = new SorobanDataBuilder().setReadWrite(batch.map((k) => k.key)).build();
    report.txs.push(await sendSoroban(server, source, Operation.restoreFootprint({}), data, "restore_footprint"));
    report.restored.push(...batch.map((k) => k.label));
  }
  for (let i = 0; i < toExtend.length; i += KEYS_PER_TX) {
    const batch = toExtend.slice(i, i + KEYS_PER_TX);
    const data = new SorobanDataBuilder().setReadOnly(batch.map((k) => k.key)).build();
    report.txs.push(await sendSoroban(server, source, Operation.extendFootprintTtl({ extendTo }), data, "extend_footprint_ttl"));
    report.extended.push(...batch.map((k) => k.label));
  }
  return report;
}

// ---- due tranches --------------------------------------------------------------

export interface ReleaseRun {
  campaign: string;
  status: "executed" | "not_due" | "failed";
  amount?: string;
  hash?: string;
  dueAt?: string;
  error?: string;
}

/** Execute every queued tranche whose 24 h delay has passed. */
export async function executeDueReleases(options: {
  contractId: string;
  rpc: UpkeepRpc;
  source: Keypair;
  now?: Date;
  env?: Env;
}): Promise<ReleaseRun[]> {
  const { contractId, rpc: server, source } = options;
  const env = { ...(options.env ?? process.env), ESCROW_CONTRACT_ID: contractId };
  const nowSecs = BigInt(Math.floor((options.now ?? new Date()).getTime() / 1000));
  const queued = await prisma.escrowCampaignCredit.findMany({
    where: { contractId, closed: false, queued: { gt: 0n } },
    select: { campaign: true },
  });
  const runs: ReleaseRun[] = [];
  for (const { campaign } of queued) {
    try {
      const chain = await readCampaign(campaign, createEscrowClient({ env }));
      if (!chain || chain.closed || BigInt(chain.queued) === 0n) continue;
      const dueAt = BigInt(chain.queued_at) + BigInt(RELEASE_DELAY_SECS);
      if (nowSecs < dueAt) {
        runs.push({ campaign, status: "not_due", amount: String(chain.queued), dueAt: new Date(Number(dueAt) * 1000).toISOString() });
        continue;
      }
      const account = await server.getAccount(source.publicKey());
      const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: networkPassphrase() })
        .addOperation(new Contract(contractId).call("execute_release", nativeToScVal(campaign, { type: "string" })))
        .setTimeout(SUBMIT_TIMEOUT_SECONDS)
        .build();
      const sim = await server.simulateTransaction(tx);
      if (rpc.Api.isSimulationError(sim)) throw toEscrowError("execute_release", sim.error);
      const prepared = rpc.assembleTransaction(tx, sim).build();
      prepared.sign(source);
      const sent = await submitWalletCall(prepared, "execute_release", server);
      runs.push({ campaign, status: "executed", amount: String(chain.queued), hash: sent.hash });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      runs.push({ campaign, status: "failed", error: message, hash: (error as { hash?: string }).hash });
      Sentry.captureException(error, { extra: { contractId, campaign } });
    }
  }
  return runs;
}

// ---- indexer lag -----------------------------------------------------------------

/** Alert (Sentry + Discord PAGE, deduped) when the indexer is lagging or has a gap. */
export async function alertOnIndexerLag(contractId: string, server: Pick<rpc.Server, "getLatestLedger">): Promise<IndexerHealth & { alerted: boolean }> {
  const health = await indexerHealth(contractId, server);
  if (health.status !== "lagging" && health.status !== "gap" && health.status !== "never_run") return { ...health, alerted: false };
  const detail =
    health.status === "never_run"
      ? "The escrow indexer has never run."
      : health.status === "gap"
        ? `The index has a gap: ${health.lastError ?? "see escrow_index_cursors"}.`
        : `The index is ${health.lagLedgers} ledgers (~${Math.round((health.lagSeconds ?? 0) / 60)} min) behind RPC.`;
  Sentry.captureMessage(`escrow indexer ${health.status}: ${detail}`, { level: "error", extra: { contractId } });
  await sendDedupedDiscordAlert({
    key: `escrow-index-lag:${contractId}`,
    severity: "PAGE",
    title: `Escrow indexer: ${health.status.replace("_", " ")}`,
    lines: [
      `Contract ${contractId}`,
      detail,
      `Last run ${health.lastRunAt ?? "never"}${health.lastError ? `, last error: ${health.lastError}` : ""}.`,
      "Partner dashboards may show funds as sent but not credited. See docs/escrow-runbook.md.",
    ],
  });
  return { ...health, alerted: true };
}

// ---- the job ---------------------------------------------------------------------

export interface UpkeepReport {
  releases: ReleaseRun[];
  ttl: TtlReport | { error: string };
  indexer: (IndexerHealth & { alerted: boolean }) | { error: string };
}

/** One scheduled run: index, execute what's due, index again, keep TTLs up, check lag. */
export async function runEscrowUpkeep(options: {
  contractId: string;
  rpc: UpkeepRpc;
  source: Keypair;
  startLedger?: number;
  now?: Date;
}): Promise<UpkeepReport> {
  const { contractId, rpc: server, source, startLedger } = options;
  const index = () => indexEscrowEvents({ contractId, rpc: server, startLedger }).catch(() => undefined);
  await index();
  const releases = await executeDueReleases({ contractId, rpc: server, source, now: options.now });
  if (releases.some((r) => r.status === "executed")) await index();
  const ttl = await extendEscrowTtls({ contractId, rpc: server, source }).catch((e: Error) => {
    Sentry.captureException(e, { extra: { contractId, step: "ttl" } });
    return { error: e.message };
  });
  const indexer = await alertOnIndexerLag(contractId, server).catch((e: Error) => ({ error: e.message }));
  return { releases, ttl, indexer };
}
