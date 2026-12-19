// Live escrow balances for the public proof page (#262), read through Stellar
// RPC from the escrow contract's `campaign()` and `balance()`, the same reads
// the partner dashboard uses. A campaign that can't be read shows as unknown,
// never as zero.
import prisma from "@/lib/prisma";
import { rpcChainReader, type ChainReader } from "@/lib/partner/campaigns";

export interface ProofEscrowCampaign {
  /** The escrow's campaign key (the partner campaign's id). */
  campaign: string;
  name: string;
  contractId: string;
  status: "funded" | "closed" | "unknown";
  /** From `balance()`, USDC units as strings; null when unknown. */
  escrowed: string | null;
  released: string | null;
  /** From `campaign()`: everything ever funded and returned to the funder. */
  funded: string | null;
  returned: string | null;
}

export interface ProofEscrowView {
  campaigns: ProofEscrowCampaign[];
  /** Sum over the campaigns that were read; null if any couldn't be. */
  totalEscrowed: string | null;
  totalReleased: string | null;
}

type Row = { id: string; name: string; contractId: string };

/** Read every funded partner campaign's balance. Never throws for one campaign. */
export async function readEscrowBalances(
  rows?: Row[],
  readerFor: (contractId: string) => ChainReader = rpcChainReader,
): Promise<ProofEscrowView> {
  const list =
    rows ??
    (await prisma.partnerCampaign.findMany({
      select: { id: true, name: true, contractId: true },
      orderBy: { createdAt: "asc" },
    }));

  const readers = new Map<string, ChainReader>();
  const reader = (contractId: string) => {
    let r = readers.get(contractId);
    if (!r) readers.set(contractId, (r = readerFor(contractId)));
    return r;
  };

  const results = await Promise.all(
    list.map(async (row): Promise<ProofEscrowCampaign | null> => {
      try {
        const chain = await reader(row.contractId).campaign(row.id);
        if (!chain) return null; // never funded: nothing on-chain to show
        const balance = await reader(row.contractId).balance(row.id);
        return {
          campaign: row.id,
          name: row.name,
          contractId: row.contractId,
          status: chain.closed ? "closed" : "funded",
          escrowed: balance.escrowed.toString(),
          released: balance.released.toString(),
          funded: chain.funded.toString(),
          returned: chain.returned.toString(),
        };
      } catch {
        return {
          campaign: row.id,
          name: row.name,
          contractId: row.contractId,
          status: "unknown",
          escrowed: null,
          released: null,
          funded: null,
          returned: null,
        };
      }
    }),
  );
  const campaigns = results.filter((c): c is ProofEscrowCampaign => c !== null);
  const sum = (key: "escrowed" | "released") =>
    campaigns.some((c) => c[key] === null)
      ? null
      : campaigns.reduce((acc, c) => acc + BigInt(c[key]!), 0n).toString();
  return { campaigns, totalEscrowed: sum("escrowed"), totalReleased: sum("released") };
}
