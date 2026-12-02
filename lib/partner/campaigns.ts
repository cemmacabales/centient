// Partner campaigns (#251): created behind a SEP-10 session, funded into the
// escrow under their own id, and shown with amounts read from the contract
// through Stellar RPC. Centient's database stores the name, the intended budget
// and cap, and who owns it; never a balance.
import prisma from "@/lib/prisma";
import { usdcToUnits } from "@/lib/stellar/config";
import {
  createEscrowClient,
  escrowContractId,
  readBalance,
  readCampaign,
  type Balance,
  type Campaign as ChainCampaign,
} from "@/lib/stellar/escrow";
import { RELEASE_DELAY_SECONDS } from "./constants";

/** A testnet pilot ceiling; the contract itself has none. */
export const MAX_BUDGET_UNITS = usdcToUnits("100000");
export const MAX_NAME_LENGTH = 80;

export type CreateCampaignInput = { name: unknown; budget: unknown; trancheCap: unknown };

export type CreateCampaignResult =
  | { ok: true; id: string }
  | { ok: false; error: "invalid_name" | "invalid_budget" | "invalid_cap" };

function units(value: unknown): bigint | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  try {
    const u = usdcToUnits(String(value).trim());
    return u > 0n ? u : null;
  } catch {
    return null;
  }
}

export async function createPartnerCampaign(account: string, input: CreateCampaignInput): Promise<CreateCampaignResult> {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name || name.length > MAX_NAME_LENGTH) return { ok: false, error: "invalid_name" };
  const budget = units(input.budget);
  if (!budget || budget > MAX_BUDGET_UNITS) return { ok: false, error: "invalid_budget" };
  const cap = units(input.trancheCap);
  if (!cap || cap > budget) return { ok: false, error: "invalid_cap" };

  const row = await prisma.partnerCampaign.create({
    data: { partnerAccount: account, contractId: escrowContractId(), name, budgetUnits: budget, trancheCapUnits: cap },
  });
  return { ok: true, id: row.id };
}

export type FundingStatus = "not_funded" | "funded" | "closed";

export interface PartnerCampaignView {
  id: string;
  name: string;
  contractId: string;
  budget: string;
  trancheCap: string;
  createdAt: string;
  status: FundingStatus;
  /** From the contract's `balance()`, in USDC units as strings. */
  escrowed: string;
  released: string;
  /** From `campaign()`: the queued tranche and when it can first be released. */
  queued: string;
  earliestRelease: string | null;
  /** The on-chain tranche cap, which the latest `fund` set. */
  onChainCap: string | null;
  funded: string;
  returned: string;
  /** Set when the contract couldn't be read; the amounts are then unknown, not zero. */
  readError?: string;
}

export type ChainReader = {
  balance(campaign: string): Promise<Balance>;
  campaign(campaign: string): Promise<ChainCampaign | null>;
};

export function rpcChainReader(contractId: string): ChainReader {
  const client = createEscrowClient({ env: { ...process.env, ESCROW_CONTRACT_ID: contractId } });
  return {
    balance: (c) => readBalance(c, client),
    campaign: (c) => readCampaign(c, client),
  };
}

type Row = { id: string; name: string; contractId: string; budgetUnits: bigint; trancheCapUnits: bigint; createdAt: Date };

export async function viewCampaign(row: Row, reader: ChainReader = rpcChainReader(row.contractId)): Promise<PartnerCampaignView> {
  const base = {
    id: row.id,
    name: row.name,
    contractId: row.contractId,
    budget: row.budgetUnits.toString(),
    trancheCap: row.trancheCapUnits.toString(),
    createdAt: row.createdAt.toISOString(),
  };
  try {
    const chain = await reader.campaign(row.id);
    if (!chain) {
      return { ...base, status: "not_funded", escrowed: "0", released: "0", queued: "0", earliestRelease: null, onChainCap: null, funded: "0", returned: "0" };
    }
    const balance = await reader.balance(row.id);
    const queuedAt = Number(chain.queued_at);
    return {
      ...base,
      status: chain.closed ? "closed" : "funded",
      escrowed: balance.escrowed.toString(),
      released: balance.released.toString(),
      queued: chain.queued.toString(),
      earliestRelease: chain.queued > 0n ? new Date((queuedAt + RELEASE_DELAY_SECONDS) * 1000).toISOString() : null,
      onChainCap: chain.tranche_cap.toString(),
      funded: chain.funded.toString(),
      returned: chain.returned.toString(),
    };
  } catch (error) {
    return {
      ...base,
      status: "not_funded",
      escrowed: "0",
      released: "0",
      queued: "0",
      earliestRelease: null,
      onChainCap: null,
      funded: "0",
      returned: "0",
      readError: error instanceof Error ? error.message : "unreadable",
    };
  }
}

/** The partner's campaigns, newest first, each read from the contract. */
export async function listPartnerCampaigns(account: string, reader?: ChainReader): Promise<PartnerCampaignView[]> {
  const rows = await prisma.partnerCampaign.findMany({
    where: { partnerAccount: account },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
  return Promise.all(rows.map((r) => viewCampaign(r, reader)));
}

/** One of the partner's own campaigns, or null: another partner's is not found. */
export function findOwnCampaign(account: string, id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return Promise.resolve(null);
  return prisma.partnerCampaign.findFirst({ where: { id, partnerAccount: account } });
}
