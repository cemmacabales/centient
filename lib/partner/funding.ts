// Fund with Varial (#254, SOW feature 7): a partner moves USDC from its wallet
// into the escrow for one of its campaigns.
//
// The server checks the wallet first (trustline, enough USDC), builds and
// simulates `fund(campaign, funder, amount, tranche_cap)` with the partner as
// the source, and Varial signs it. The server submits it only if it's exactly
// that call (lib/stellar/escrow/wallet-call), then runs the indexer once, so
// the dashboard can show it credited (#252) rather than only sent. Nothing is
// written before the transaction lands, so a refusal at any step leaves no
// partial state: no row, no credit, no USDC moved.
import { usdcAsset, server as horizon, usdcToUnits } from "@/lib/stellar/config";
import { EscrowError, readCampaign, createEscrowClient } from "@/lib/stellar/escrow";
import { indexEscrowEvents } from "@/lib/stellar/escrow/indexer";
import { createRpcTransport, rpcTimeoutMs, rpcUrl } from "@/lib/stellar/rpc";
import prisma from "@/lib/prisma";

/**
 * Partner funding is gated on M2-T1 (#250, the authorization-path suite): it
 * stays off until ESCROW_PARTNER_FUNDING=on, which production sets only once
 * #250 is closed.
 */
export function partnerFundingEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return env.ESCROW_PARTNER_FUNDING?.trim() === "on";
}

export { FUNDING_MESSAGES, type FundingRefusal } from "./funding-messages";
import type { FundingRefusal } from "./funding-messages";

/** The wallet's USDC balance in units, or why it can't fund at all. */
export async function walletUsdc(account: string): Promise<{ ok: true; units: bigint } | { ok: false; reason: "no_account" | "no_trustline" }> {
  const asset = usdcAsset();
  let record;
  try {
    record = await horizon().loadAccount(account);
  } catch (error) {
    if ((error as { response?: { status?: number } }).response?.status === 404) return { ok: false, reason: "no_account" };
    throw error;
  }
  const line = record.balances.find(
    (b) => b.asset_type !== "native" && "asset_code" in b && b.asset_code === asset.getCode() && b.asset_issuer === asset.getIssuer(),
  );
  if (!line) return { ok: false, reason: "no_trustline" };
  return { ok: true, units: usdcToUnits(line.balance) };
}

export function parseAmount(value: unknown): bigint | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  try {
    const units = usdcToUnits(String(value).trim());
    return units > 0n ? units : null;
  } catch {
    return null;
  }
}

/** Everything that can refuse a fund before the wallet is asked to sign. */
export async function checkFunding(
  account: string,
  row: { id: string; contractId: string; budgetUnits: bigint },
  amount: bigint | null,
): Promise<{ ok: true; amount: bigint } | { ok: false; reason: FundingRefusal }> {
  if (!partnerFundingEnabled()) return { ok: false, reason: "funding_off" };
  if (!amount) return { ok: false, reason: "invalid_amount" };
  const chain = await readCampaign(row.id, createEscrowClient({ env: { ...process.env, ESCROW_CONTRACT_ID: row.contractId } }));
  if (chain?.closed) return { ok: false, reason: "campaign_closed" };
  if ((chain?.funded ?? 0n) + amount > row.budgetUnits) return { ok: false, reason: "above_budget" };
  const wallet = await walletUsdc(account);
  if (!wallet.ok) return { ok: false, reason: wallet.reason };
  if (wallet.units < amount) return { ok: false, reason: "insufficient_usdc" };
  return { ok: true, amount };
}

/** A simulation refusal from the USDC contract, as a funding reason. */
export function refusalFromSimulation(error: unknown): FundingRefusal | null {
  if (!(error instanceof EscrowError)) return null;
  if (error.contractError === "CampaignClosed") return "campaign_closed";
  const text = `${error.message} ${String((error.cause as Error | undefined)?.message ?? "")}`;
  // The SAC's own errors surface through the escrow's transfer call.
  if (/trustline/i.test(text) || /#13\b/.test(text)) return "no_trustline";
  if (/balance/i.test(text) || /#10\b/.test(text)) return "insufficient_usdc";
  return null;
}

/** Index the escrow once, best effort, so a fresh fund is credited right away. */
export async function indexNow(contractId: string): Promise<void> {
  const start = Number(process.env.ESCROW_INDEX_START_LEDGER);
  await indexEscrowEvents({
    contractId,
    rpc: createRpcTransport(rpcUrl(), rpcTimeoutMs()),
    startLedger: Number.isInteger(start) && start > 0 ? start : undefined,
  }).catch(() => undefined);
}

/** Whether the indexer has credited the fund in `txHash` (#252). */
export async function fundCredited(contractId: string, campaign: string, txHash: string) {
  return prisma.escrowEvent.findFirst({
    where: { contractId, campaign, txHash, kind: "funded" },
    select: { id: true, ledger: true, amount: true },
  });
}
