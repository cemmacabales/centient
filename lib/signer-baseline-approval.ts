// Approving a signer baseline (#249): the only path that writes one.
//
// The live set is read through Stellar RPC at approval time, never typed in, so
// what gets approved is what's on the ledger. A set any single key controls is
// refused. The new baseline and its log row are written in one transaction, so
// there is never a baseline change without a matching SignerBaselineApproval.
import type { Prisma } from "@/app/generated/prisma/client";
import prisma from "@/lib/prisma";
import {
  diffSignerSets,
  parseStoredSigners,
  toSignerSet,
  weakSignerSetReasons,
  type SignerRole,
  type SignerSet,
} from "@/lib/stellar/signer-monitor";

export interface BaselineApprovalInput {
  role: SignerRole;
  account: string;
  /** The set just read from the ledger. */
  current: SignerSet;
  approvedBy: string;
  note?: string;
}

export type BaselineApprovalResult =
  | { status: "approved"; differences: string[]; first: boolean }
  | { status: "unchanged" }
  | { status: "refused"; reasons: string[] };

type Db = Pick<typeof prisma, "$transaction" | "signerBaseline">;

function storedSet(row: {
  masterWeight: number;
  lowThreshold: number;
  medThreshold: number;
  highThreshold: number;
  signers: Prisma.JsonValue;
}): SignerSet {
  return toSignerSet({
    masterWeight: row.masterWeight,
    low: row.lowThreshold,
    med: row.medThreshold,
    high: row.highThreshold,
    signers: parseStoredSigners(row.signers),
  });
}

/** Compare the live set with the stored baseline without writing anything. */
export async function previewSignerBaseline(
  account: string,
  current: SignerSet,
  db: Db = prisma,
): Promise<{ baseline: SignerSet | null; differences: string[]; weak: string[] }> {
  const row = await db.signerBaseline.findUnique({ where: { account } });
  const baseline = row ? storedSet(row) : null;
  return {
    baseline,
    differences: baseline ? diffSignerSets(baseline, toSignerSet(current)) : [],
    weak: weakSignerSetReasons(current),
  };
}

/** Make `current` the approved baseline for `account`, and log the approval. */
export async function approveSignerBaseline(
  input: BaselineApprovalInput,
  db: Db = prisma,
): Promise<BaselineApprovalResult> {
  const approvedBy = input.approvedBy.trim();
  if (!approvedBy) return { status: "refused", reasons: ["--by (who approves) is required"] };
  const current = toSignerSet(input.current);
  const weak = weakSignerSetReasons(current);
  if (weak.length > 0) return { status: "refused", reasons: weak };

  return db.$transaction(async (tx) => {
    const row = await tx.signerBaseline.findUnique({ where: { account: input.account } });
    if (row && row.role !== input.role) {
      return {
        status: "refused" as const,
        reasons: [`this account's baseline is for role ${row.role}, not ${input.role}`],
      };
    }
    const previous = row ? storedSet(row) : null;
    const differences = previous ? diffSignerSets(previous, current) : [];
    if (previous && differences.length === 0) return { status: "unchanged" as const };

    const next = {
      masterWeight: current.masterWeight,
      lowThreshold: current.low,
      medThreshold: current.med,
      highThreshold: current.high,
      signers: current.signers as unknown as Prisma.InputJsonValue,
      approvedBy,
      note: input.note?.trim() || null,
      approvedAt: new Date(),
    };
    await tx.signerBaseline.upsert({
      where: { account: input.account },
      create: { account: input.account, role: input.role, ...next },
      update: next,
    });
    await tx.signerBaselineApproval.create({
      data: {
        account: input.account,
        role: input.role,
        previous: (previous ?? undefined) as unknown as Prisma.InputJsonValue | undefined,
        next: current as unknown as Prisma.InputJsonValue,
        approvedBy,
        note: input.note?.trim() || null,
      },
    });
    return { status: "approved" as const, differences, first: previous === null };
  });
}
