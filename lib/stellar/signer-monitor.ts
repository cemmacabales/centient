// Signer-set monitor (#249, SOW feature 17).
//
// Every wallet-health run reads the payout account's and the cold reserve's
// ledger entries through Stellar RPC `getLedgerEntries` and compares their
// signers, weights and thresholds with an approved baseline. Any difference is
// a PAGE through the existing alert channel and shows red on the status page.
//
// "Unknown" is never "OK": an RPC failure, a missing baseline or a broken
// baseline store each get their own status, and only an exact match with an
// approved baseline reads as "ok".
//
// The baseline changes only through `npm run signers:baseline -- --approve`
// (scripts/signer-baseline.ts), which logs every approval. This module reads it
// and never writes it.
import { StrKey } from "@stellar/stellar-sdk";
import type { HealthAlert } from "@/lib/health-alert";
import {
  StellarRpcError,
  readAccountSigners,
  type AccountSigner,
  type AccountSignerSet,
} from "@/lib/stellar/rpc";

type Env = Readonly<Record<string, string | undefined>>;

export type SignerRole = "payout" | "cold_reserve";

export const SIGNER_ROLE_LABEL: Record<SignerRole, string> = {
  payout: "Payout account",
  cold_reserve: "Cold reserve",
};

const ROLE_ENV: Record<SignerRole, string> = {
  payout: "STELLAR_PLATFORM_ACCOUNT",
  cold_reserve: "STELLAR_COLD_RESERVE_ACCOUNT",
};

/** The comparable part of a signer set: what the baseline pins. */
export interface SignerSet {
  masterWeight: number;
  low: number;
  med: number;
  high: number;
  signers: AccountSigner[];
}

export interface SignerBaselineRecord extends SignerSet {
  account: string;
  role: SignerRole;
  approvedBy: string;
  approvedAt: string;
}

export type SignerCheckStatus =
  /** Matches the approved baseline exactly. */
  | "ok"
  /** Differs from the approved baseline. */
  | "changed"
  /** The account or its baseline couldn't be read: not known to be OK. */
  | "unknown"
  /** No baseline has been approved for this account yet. */
  | "no_baseline"
  /** The account's address isn't configured on this deployment. */
  | "unconfigured";

export interface SignerCheck {
  role: SignerRole;
  account: string | null;
  status: SignerCheckStatus;
  /** Plain-language differences from the baseline; empty unless "changed". */
  differences: string[];
  /** The live set, when it was read. */
  current: SignerSet | null;
  baseline: { approvedBy: string; approvedAt: string } | null;
  /** RPC's latest ledger at the read, when it was read. */
  latestLedger: number | null;
  /** Why the status is "unknown" (an error code, never a message or URL). */
  reason: string | null;
}

/**
 * The monitored accounts, from the same settings the payout rail uses. An unset
 * setting is `account: null`; a set but malformed one is `invalid: true`, which
 * the check reports as unknown, never as unconfigured.
 */
export function monitoredAccounts(
  env: Env = process.env,
): Array<{ role: SignerRole; account: string | null; invalid: boolean }> {
  return (Object.keys(ROLE_ENV) as SignerRole[]).map((role) => {
    const raw = env[ROLE_ENV[role]]?.trim();
    if (!raw) return { role, account: null, invalid: false };
    const valid = StrKey.isValidEd25519PublicKey(raw);
    return { role, account: valid ? raw : null, invalid: !valid };
  });
}

/** Strip a read down to what the baseline compares, signers sorted by key. */
export function toSignerSet(read: SignerSet): SignerSet {
  return {
    masterWeight: read.masterWeight,
    low: read.low,
    med: read.med,
    high: read.high,
    signers: [...read.signers]
      .map((s) => ({ key: s.key, weight: s.weight }))
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)),
  };
}

const short = (key: string) => `${key.slice(0, 6)}…${key.slice(-4)}`;

/** Every way `current` differs from `baseline`, in words. Empty when equal. */
export function diffSignerSets(baseline: SignerSet, current: SignerSet): string[] {
  const out: string[] = [];
  if (baseline.masterWeight !== current.masterWeight) {
    out.push(`master weight ${baseline.masterWeight} → ${current.masterWeight}`);
  }
  for (const level of ["low", "med", "high"] as const) {
    if (baseline[level] !== current[level]) {
      out.push(`${level} threshold ${baseline[level]} → ${current[level]}`);
    }
  }
  const before = new Map(baseline.signers.map((s) => [s.key, s.weight]));
  const after = new Map(current.signers.map((s) => [s.key, s.weight]));
  for (const [key, weight] of after) {
    const was = before.get(key);
    if (was === undefined) out.push(`signer added ${short(key)} (weight ${weight})`);
    else if (was !== weight) out.push(`signer ${short(key)} weight ${was} → ${weight}`);
  }
  for (const [key, weight] of before) {
    if (!after.has(key)) out.push(`signer removed ${short(key)} (weight ${weight})`);
  }
  return out;
}

/**
 * Reasons a signer set must not become a baseline: any one key (the master
 * included) that reaches the medium threshold alone could pay or change signers.
 * Empty when the set needs at least two signatures.
 */
export function weakSignerSetReasons(set: SignerSet): string[] {
  const reasons: string[] = [];
  if (set.low < 2 || set.med < 2 || set.high < 2) {
    reasons.push(`thresholds ${set.low}/${set.med}/${set.high}: every threshold must be at least 2`);
  }
  const weights = [set.masterWeight, ...set.signers.map((s) => s.weight)];
  if (weights.some((w) => w >= set.med)) {
    reasons.push(`a single key reaches the medium threshold ${set.med}`);
  }
  return reasons;
}

export interface CheckSignerSetsDeps {
  env?: Env;
  read?: (account: string) => Promise<AccountSignerSet | null>;
  loadBaselines?: () => Promise<SignerBaselineRecord[]>;
}

/**
 * Check every monitored account against its baseline. Never throws: each
 * account's failure becomes its own "unknown", so one bad read can't hide the
 * other account or read as healthy.
 */
export async function checkSignerSets(deps: CheckSignerSetsDeps = {}): Promise<SignerCheck[]> {
  const env = deps.env ?? process.env;
  const read = deps.read ?? ((account: string) => readAccountSigners(account, { env }));
  const loadBaselines = deps.loadBaselines ?? loadSignerBaselines;

  const accounts = monitoredAccounts(env);
  let baselines: SignerBaselineRecord[] | null = null;
  let baselineError = false;
  try {
    baselines = await loadBaselines();
  } catch (error) {
    baselineError = true;
    console.error(
      "[signer-monitor] baselines unavailable",
      error instanceof Error ? error.constructor?.name : typeof error,
    );
  }

  return Promise.all(
    accounts.map(async ({ role, account, invalid }): Promise<SignerCheck> => {
      const base: SignerCheck = {
        role,
        account,
        status: "unknown",
        differences: [],
        current: null,
        baseline: null,
        latestLedger: null,
        reason: null,
      };
      if (invalid) return { ...base, reason: "invalid_account_setting" };
      if (!account) return { ...base, status: "unconfigured" };

      let live: AccountSignerSet | null;
      try {
        live = await read(account);
      } catch (error) {
        const reason = error instanceof StellarRpcError ? `rpc_${error.code}` : "read_failed";
        return { ...base, reason };
      }
      if (live === null) {
        // The account is gone (merged) or the address is wrong. Not OK.
        return { ...base, reason: "account_not_found" };
      }
      const current = toSignerSet(live);
      const withRead = { ...base, current, latestLedger: live.latestLedger };

      if (baselineError || baselines === null) {
        return { ...withRead, reason: "baseline_unavailable" };
      }
      const baseline = baselines.find((b) => b.account === account && b.role === role);
      if (!baseline) return { ...withRead, status: "no_baseline" };

      const differences = diffSignerSets(toSignerSet(baseline), current);
      return {
        ...withRead,
        status: differences.length === 0 ? "ok" : "changed",
        differences,
        baseline: { approvedBy: baseline.approvedBy, approvedAt: baseline.approvedAt },
      };
    }),
  );
}

/** The alerts a set of checks warrants: PAGE on a change, WARN when not known. */
export function signerMonitorAlerts(checks: SignerCheck[]): HealthAlert[] {
  const alerts: HealthAlert[] = [];
  for (const check of checks) {
    const label = SIGNER_ROLE_LABEL[check.role];
    const where = check.account ? short(check.account) : "not configured";
    if (check.status === "changed") {
      alerts.push({
        key: `signer-set-changed:${check.role}`,
        severity: "PAGE",
        title: `${label} signer set changed`,
        lines: [
          `${where} no longer matches its approved baseline`,
          ...check.differences,
          "If this change was planned, approve it: npm run signers:baseline -- --approve",
        ],
      });
    } else if (check.status === "unknown") {
      alerts.push({
        key: `signer-monitor-unknown:${check.role}`,
        severity: "WARN",
        title: `${label} signer set is unknown`,
        lines: [`${where} could not be checked (${check.reason ?? "unknown"})`],
      });
    } else if (check.status === "no_baseline") {
      alerts.push({
        key: `signer-baseline-missing:${check.role}`,
        severity: "WARN",
        title: `${label} has no approved signer baseline`,
        lines: [`Approve one: npm run signers:baseline -- --account ${check.role} --approve`],
      });
    }
  }
  return alerts;
}

/** The approved baselines from the database. Throws if they can't be read. */
export async function loadSignerBaselines(): Promise<SignerBaselineRecord[]> {
  const { default: prisma } = await import("@/lib/prisma");
  const rows = await prisma.signerBaseline.findMany();
  return rows.map((row) => ({
    account: row.account,
    role: row.role as SignerRole,
    masterWeight: row.masterWeight,
    low: row.lowThreshold,
    med: row.medThreshold,
    high: row.highThreshold,
    signers: parseStoredSigners(row.signers),
    approvedBy: row.approvedBy,
    approvedAt: row.approvedAt.toISOString(),
  }));
}

/** A stored signer list, checked rather than trusted. */
export function parseStoredSigners(value: unknown): AccountSigner[] {
  if (!Array.isArray(value)) throw new Error("stored signers is not a list");
  return value.map((item) => {
    const key = (item as { key?: unknown })?.key;
    const weight = (item as { weight?: unknown })?.weight;
    if (typeof key !== "string" || typeof weight !== "number" || !Number.isInteger(weight)) {
      throw new Error("stored signer is malformed");
    }
    return { key, weight };
  });
}
