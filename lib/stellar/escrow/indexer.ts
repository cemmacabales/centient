// The campaign escrow's event indexer (#252, SOW feature 5).
//
// Pages Stellar RPC `getEvents` for the escrow contract from a persisted
// cursor, decodes each event, and records it exactly once: `escrow_events.id`
// is the RPC event ID, so the database refuses a second row for the same event.
// Only an event's first insert credits its campaign, so replaying a range, or a
// run that overlaps the last, credits nothing twice.
//
// Each page's events, credits and the cursor after it are one transaction: a
// crash leaves the cursor where the last committed page ended, and the next run
// resumes there, with no gap and no duplicate.
//
// RPC keeps only a recent window (about 7 days on testnet). If the cursor has
// fallen out of it, events were lost to us: the indexer marks the gap, alerts,
// and stops, rather than skip ahead silently. Long-range history stays on
// Horizon (reconciler, proof page).
import * as Sentry from "@sentry/nextjs";
import { rpc, scValToNative, type xdr } from "@stellar/stellar-sdk";
import prisma from "@/lib/prisma";
import { Prisma } from "@/app/generated/prisma/client";
import { sendDedupedDiscordAlert } from "@/lib/health-alert";
import { emitFundedWorkAvailable } from "@/lib/email-queue";

export const ESCROW_EVENT_KINDS = [
  "funded",
  "release_queued",
  "released",
  "refunded",
  "reclaimed",
  "anchored",
] as const;
export type EscrowEventKind = (typeof ESCROW_EVENT_KINDS)[number];

/** Ledgers close about every 5 s. */
export const SECONDS_PER_LEDGER = 5;
export const PAGE_LIMIT = 100;
export const MAX_PAGES_PER_RUN = 50;

export interface DecodedEscrowEvent {
  id: string;
  contractId: string;
  ledger: number;
  ledgerClosedAt: Date;
  txHash: string;
  kind: EscrowEventKind;
  campaign: string;
  amount: bigint | null;
  data: Record<string, unknown>;
}

function jsonSafe(value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Uint8Array) return Buffer.from(value).toString("hex");
  if (Array.isArray(value)) return value.map(jsonSafe);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, jsonSafe(v)]));
  }
  return value;
}

/**
 * Decode one RPC event, or null for anything that isn't one of the escrow's
 * six events (another contract's, a diagnostic event, an unknown name).
 * Topics are `[event name, campaign]`; the data is a map of the other fields.
 */
export function decodeEscrowEvent(event: rpc.Api.EventResponse, contractId: string): DecodedEscrowEvent | null {
  if (event.type !== "contract") return null;
  if (event.contractId && event.contractId.contractId() !== contractId) return null;
  const [name, campaign] = event.topic.map((t: xdr.ScVal) => scValToNative(t));
  if (!ESCROW_EVENT_KINDS.includes(name) || typeof campaign !== "string") return null;
  const data = scValToNative(event.value) as Record<string, unknown>;
  const kind = name as EscrowEventKind;
  const amount = kind === "anchored" ? null : BigInt(data.amount as bigint);
  return {
    id: event.id,
    contractId,
    ledger: event.ledger,
    ledgerClosedAt: new Date(event.ledgerClosedAt),
    txHash: event.txHash,
    kind,
    campaign,
    amount,
    data: jsonSafe(data) as Record<string, unknown>,
  };
}

type Tx = Prisma.TransactionClient;

/** A release that funded a Centient campaign, for the new-work notice after commit. */
interface FundedRelease {
  campaignId: string;
  txHash: string;
  at: Date;
}

/**
 * #253: a released tranche lands in the payout account, and the Centient
 * campaign it funds gets the same amount on its balance, so contributors can
 * be paid from it. Same transaction as the event's first insert: once only.
 */
async function creditRelease(tx: Tx, e: DecodedEscrowEvent, amount: bigint): Promise<FundedRelease | null> {
  const link = await tx.partnerCampaign.findFirst({
    where: { id: e.campaign, contractId: e.contractId },
    select: { campaignId: true },
  });
  if (!link?.campaignId || amount <= 0n) return null;
  await tx.campaignBalance.upsert({
    where: { campaignId: link.campaignId },
    create: { campaignId: link.campaignId, balanceUnits: amount },
    update: { balanceUnits: { increment: amount } },
  });
  await tx.balanceLedger.create({
    data: { campaignId: link.campaignId, type: "DEPOSIT", amountUnits: amount, note: `escrow tranche released ${e.txHash}` },
  });
  return { campaignId: link.campaignId, txHash: e.txHash, at: e.ledgerClosedAt };
}

/** Record one event; credit its campaign only if this is the event's first insert. */
async function recordOnce(tx: Tx, e: DecodedEscrowEvent, funded: FundedRelease[] = []): Promise<boolean> {
  const inserted = await tx.escrowEvent.createMany({
    data: [
      {
        id: e.id,
        contractId: e.contractId,
        ledger: e.ledger,
        ledgerClosedAt: e.ledgerClosedAt,
        txHash: e.txHash,
        kind: e.kind,
        campaign: e.campaign,
        amount: e.amount,
        data: e.data as Prisma.InputJsonValue,
      },
    ],
    skipDuplicates: true,
  });
  if (inserted.count === 0) return false;

  const key = { contractId_campaign: { contractId: e.contractId, campaign: e.campaign } };
  const amount = e.amount ?? 0n;
  const base = { events: { increment: 1 }, lastLedger: e.ledger };
  const update: Prisma.EscrowCampaignCreditUpdateInput =
    e.kind === "funded"
      ? { ...base, funded: { increment: amount }, funder: String(e.data.funder) }
      : e.kind === "release_queued"
        ? { ...base, queued: amount }
        : e.kind === "released"
          ? { ...base, released: { increment: amount }, queued: 0n }
          : e.kind === "refunded" || e.kind === "reclaimed"
            ? { ...base, returned: { increment: amount }, queued: 0n, closed: true }
            : base;
  await tx.escrowCampaignCredit.upsert({
    where: key,
    create: {
      contractId: e.contractId,
      campaign: e.campaign,
      funder: e.kind === "funded" ? String(e.data.funder) : null,
      funded: e.kind === "funded" ? amount : 0n,
      queued: e.kind === "release_queued" ? amount : 0n,
      released: e.kind === "released" ? amount : 0n,
      returned: e.kind === "refunded" || e.kind === "reclaimed" ? amount : 0n,
      closed: e.kind === "refunded" || e.kind === "reclaimed",
      events: 1,
      lastLedger: e.ledger,
    },
    update,
  });
  if (e.kind === "released") {
    const release = await creditRelease(tx, e, amount);
    if (release) funded.push(release);
  }
  return true;
}

/**
 * The new-work notice for each release that funded a campaign (#260's queue,
 * source `tranche_release`, keyed on the tx hash so it's sent once). Email
 * never fails the indexer.
 */
async function announceReleases(releases: FundedRelease[]): Promise<void> {
  for (const r of releases) {
    try {
      const taskCount = await prisma.task.count({ where: { campaignId: r.campaignId, disabled: false } });
      await emitFundedWorkAvailable({
        campaignId: r.campaignId,
        source: "tranche_release",
        sourceId: r.txHash,
        taskCount,
        occurredAt: r.at.toISOString(),
      });
    } catch (error) {
      Sentry.captureException(error, { extra: { campaignId: r.campaignId, txHash: r.txHash } });
    }
  }
}

/** The slice of the RPC client the indexer uses. */
export type EventsRpc = Pick<rpc.Server, "getEvents" | "getLatestLedger">;

export interface IndexReport {
  status: "ok" | "gap" | "error";
  contractId: string;
  pages: number;
  read: number;
  recorded: number;
  duplicates: number;
  coveredLedger: number;
  latestLedger: number;
  lagLedgers: number;
  error?: string;
}

/** The ledger a `getEvents` cursor points at (its TOID's high 32 bits). */
export function cursorLedger(cursor: string): number {
  const toid = BigInt(cursor.split("-")[0]);
  return Number(toid >> 32n);
}

const OUT_OF_RETENTION = /start(Ledger)? must be|before the oldest|out of range|outside (of )?the (retention|range)|cursor.*(old|invalid)/i;

async function markGap(contractId: string, detail: string): Promise<void> {
  await prisma.escrowIndexCursor.update({
    where: { contractId },
    data: { gapDetected: true, lastError: detail, lastRunAt: new Date() },
  });
  Sentry.captureMessage(`escrow indexer gap: ${detail}`, { level: "error", extra: { contractId } });
  await sendDedupedDiscordAlert({
    key: `escrow-index-gap:${contractId}`,
    severity: "PAGE",
    title: "Escrow indexer: events fell out of RPC's window",
    lines: [
      `Contract ${contractId}`,
      detail,
      "The index has a gap and the indexer has stopped. Rebuild it from Horizon/an archive RPC before crediting more (docs/escrow-runbook.md).",
    ],
  });
}

/**
 * One indexer run: read pages from the cursor until RPC has no more, or
 * `maxPages`. Never skips: a cursor outside RPC's window stops the run with
 * `status: "gap"` and an alert.
 */
export async function indexEscrowEvents(options: {
  contractId: string;
  rpc: EventsRpc;
  startLedger?: number;
  pageLimit?: number;
  maxPages?: number;
}): Promise<IndexReport> {
  const { contractId, rpc: server } = options;
  const pageLimit = options.pageLimit ?? PAGE_LIMIT;
  const maxPages = options.maxPages ?? MAX_PAGES_PER_RUN;
  const report: IndexReport = {
    status: "ok",
    contractId,
    pages: 0,
    read: 0,
    recorded: 0,
    duplicates: 0,
    coveredLedger: 0,
    latestLedger: 0,
    lagLedgers: 0,
  };

  let state = await prisma.escrowIndexCursor.findUnique({ where: { contractId } });
  if (!state) {
    const start = options.startLedger ?? (await server.getLatestLedger()).sequence;
    state = await prisma.escrowIndexCursor.create({ data: { contractId, startLedger: start } });
  }
  if (state.gapDetected) {
    report.status = "gap";
    report.error = state.lastError ?? "gap detected earlier";
    await markGap(contractId, report.error);
    return report;
  }

  let cursor = state.cursor;
  const filters: rpc.Api.EventFilter[] = [{ type: "contract", contractIds: [contractId] }];
  for (let page = 0; page < maxPages; page += 1) {
    let response: rpc.Api.GetEventsResponse;
    try {
      response = await server.getEvents(
        cursor ? { filters, cursor, limit: pageLimit } : { filters, startLedger: state.startLedger, limit: pageLimit },
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (OUT_OF_RETENTION.test(message)) {
        report.status = "gap";
        report.error = `RPC refused ${cursor ? `cursor ${cursor}` : `start ledger ${state.startLedger}`}: ${message}`;
        await markGap(contractId, report.error);
        return report;
      }
      await prisma.escrowIndexCursor.update({ where: { contractId }, data: { lastError: message, lastRunAt: new Date() } });
      report.status = "error";
      report.error = message;
      return report;
    }

    // Our own check, in case RPC answers instead of refusing.
    const from = cursor ? cursorLedger(cursor) : state.startLedger;
    if (from < response.oldestLedger) {
      report.status = "gap";
      report.error = `next ledger ${from} is older than RPC's oldest ${response.oldestLedger}`;
      await markGap(contractId, report.error);
      return report;
    }

    const decoded = response.events
      .map((e) => decodeEscrowEvent(e, contractId))
      .filter((e): e is DecodedEscrowEvent => e !== null);
    const full = response.events.length >= pageLimit;
    // Caught up: RPC scanned to its latest ledger. Otherwise we've covered up
    // to the last event read.
    const covered = full ? (response.events.at(-1)?.ledger ?? from) : response.latestLedger;
    const lag = Math.max(0, response.latestLedger - covered);

    const funded: FundedRelease[] = [];
    const recorded = await prisma.$transaction(async (tx) => {
      funded.length = 0;
      let n = 0;
      for (const e of decoded) if (await recordOnce(tx, e, funded)) n += 1;
      await tx.escrowIndexCursor.update({
        where: { contractId },
        data: {
          cursor: response.cursor,
          latestLedger: response.latestLedger,
          lagLedgers: lag,
          lastRunAt: new Date(),
          lastError: null,
        },
      });
      return n;
    });
    await announceReleases(funded);

    cursor = response.cursor;
    report.pages += 1;
    report.read += decoded.length;
    report.recorded += recorded;
    report.duplicates += decoded.length - recorded;
    report.coveredLedger = covered;
    report.latestLedger = response.latestLedger;
    report.lagLedgers = lag;
    if (!full) break;
  }
  return report;
}

export interface IndexerHealth {
  status: "ok" | "lagging" | "gap" | "never_run" | "unconfigured";
  contractId?: string;
  coveredLedger?: number;
  rpcLatestLedger?: number;
  lagLedgers?: number;
  lagSeconds?: number;
  lastRunAt?: string | null;
  lastError?: string | null;
}

/** Lag above this many ledgers (~1 h) is "lagging". F20 (#263) alerts on it. */
export function maxLagLedgers(env: Readonly<Record<string, string | undefined>> = process.env): number {
  const n = Number(env.ESCROW_INDEX_MAX_LAG_LEDGERS);
  return Number.isFinite(n) && n > 0 ? n : 720;
}

/**
 * How far behind the index is right now: RPC's latest ledger minus the newest
 * ledger the index has fully read. A worker that stopped running shows up here
 * as growing lag, not as the lag it last wrote.
 */
export async function indexerHealth(contractId: string, server: Pick<rpc.Server, "getLatestLedger">): Promise<IndexerHealth> {
  const state = await prisma.escrowIndexCursor.findUnique({ where: { contractId } });
  if (!state || !state.lastRunAt) return { status: "never_run", contractId };
  const covered = state.latestLedger - state.lagLedgers;
  const latest = (await server.getLatestLedger()).sequence;
  const lag = Math.max(0, latest - covered);
  return {
    status: state.gapDetected ? "gap" : lag > maxLagLedgers() ? "lagging" : "ok",
    contractId,
    coveredLedger: covered,
    rpcLatestLedger: latest,
    lagLedgers: lag,
    lagSeconds: lag * SECONDS_PER_LEDGER,
    lastRunAt: state.lastRunAt.toISOString(),
    lastError: state.lastError,
  };
}
