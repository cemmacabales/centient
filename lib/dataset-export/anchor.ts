// Anchor an export version's Merkle root on-chain (#258). The payout account
// calls the escrow's `anchor(campaign, export, root)`: the ops key signs, and
// the policy co-signer signs only after recomputing the root itself from the
// export Centient stored. The contract keeps roots write-once.
import prisma from "@/lib/prisma";
import { createEscrowClient, EscrowError, escrowContractId, readAnchoredRoot } from "@/lib/stellar/escrow";
import { runAdminCall } from "@/lib/stellar/escrow/admin-call";
import type { EscrowAdminCall } from "@/lib/stellar/cosigner-escrow";
import { merkleRootHex } from "./merkle";
import { exportSummarySelect } from "./versions";

/** Why an export can't be anchored (yet). `status` is the HTTP answer. */
export class AnchorUnavailableError extends Error {
  constructor(
    message: string,
    readonly status = 409,
  ) {
    super(message);
    this.name = "AnchorUnavailableError";
  }
}

export interface AnchorPorts {
  /** The escrow this deployment signs for (ESCROW_CONTRACT_ID). */
  contractId: () => string;
  /** Ops-sign, co-sign and submit the call; resolves to the tx hash. */
  submit: (call: EscrowAdminCall) => Promise<string>;
  /** The root the contract holds for (campaign, export), or null. */
  readRoot: (contractId: string, campaign: string, exportId: string) => Promise<string | null>;
}

const livePorts: AnchorPorts = {
  contractId: () => escrowContractId(),
  submit: async (call) => (await runAdminCall(call)).hash,
  readRoot: (contractId, campaign, exportId) =>
    readAnchoredRoot(campaign, exportId, createEscrowClient({ env: { ...process.env, ESCROW_CONTRACT_ID: contractId } })),
};

/** The anchor tx the indexer saw for this export, when a lost reply hid it from us. */
async function indexedAnchorTx(contractId: string, campaign: string, exportId: string, root: string): Promise<string | null> {
  const events = await prisma.escrowEvent.findMany({
    where: { contractId, campaign, kind: "anchored" },
    select: { txHash: true, data: true },
  });
  const hit = events.find((e) => {
    const d = e.data as { export?: unknown; root?: unknown };
    return d.export === exportId && d.root === root;
  });
  return hit?.txHash ?? null;
}

/**
 * Anchor export `exportId`. Idempotent: an export already anchored is returned
 * as it is, and one the contract already holds (a lost reply) is recorded from
 * the indexed event once the indexer has seen it.
 */
export async function anchorExport(exportId: string, ports: AnchorPorts = livePorts) {
  const found = await prisma.datasetExport.findUnique({
    where: { id: exportId },
    select: {
      id: true,
      jsonl: true,
      merkleRoot: true,
      anchorTxHash: true,
      campaign: { select: { partnerCampaign: { select: { id: true, contractId: true } } } },
    },
  });
  if (!found) throw new AnchorUnavailableError("export not found", 404);
  if (found.anchorTxHash) {
    return prisma.datasetExport.findUniqueOrThrow({ where: { id: exportId }, select: exportSummarySelect });
  }
  const link = found.campaign.partnerCampaign;
  if (!link) throw new AnchorUnavailableError("only a partner escrow campaign's exports are anchored");
  if (!found.merkleRoot) throw new AnchorUnavailableError("an export with no rows has no root to anchor");
  const root = merkleRootHex(found.jsonl);
  if (root !== found.merkleRoot) throw new AnchorUnavailableError("the stored root doesn't match the stored export", 500);

  const configured = ports.contractId();
  if (link.contractId !== configured) {
    throw new AnchorUnavailableError(`the campaign lives in escrow ${link.contractId}, not the configured ${configured}`);
  }

  let txHash: string;
  try {
    txHash = await ports.submit({ method: "anchor", campaign: link.id, export: found.id, root });
  } catch (error) {
    if (!(error instanceof EscrowError) || error.contractError !== "AlreadyAnchored") throw error;
    const onChain = await ports.readRoot(link.contractId, link.id, found.id);
    if (onChain !== root) {
      throw new AnchorUnavailableError(`the contract holds a different root (${onChain}) for this export`, 500);
    }
    const indexed = await indexedAnchorTx(link.contractId, link.id, found.id, root);
    if (!indexed) throw new AnchorUnavailableError("anchored on-chain; waiting for the indexer to record its transaction", 503);
    txHash = indexed;
  }

  return prisma.datasetExport.update({
    where: { id: exportId },
    data: { anchorContractId: link.contractId, anchorCampaign: link.id, anchorTxHash: txHash, anchoredAt: new Date() },
    select: exportSummarySelect,
  });
}
