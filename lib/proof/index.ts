// The public proof page's data (#262): payouts from Horizon and escrow
// balances from the contract, each loaded on its own so one source failing
// leaves the other on the page.
import { buildProofView, loadPayoutHistory, payoutFilter, type ProofPayoutsView } from "@/lib/proof/payouts";
import { readEscrowBalances, type ProofEscrowView } from "@/lib/proof/escrow";
import { escrowConfigured } from "@/lib/stellar/escrow";

export interface ProofData {
  payouts: ProofPayoutsView | null;
  /** Why payouts are missing: not configured, or Horizon couldn't be read yet. */
  payoutsError: "unconfigured" | "unavailable" | null;
  escrow: ProofEscrowView | null;
  escrowError: "unconfigured" | "unavailable" | null;
}

export async function loadProofData(): Promise<ProofData> {
  const [payouts, escrow] = await Promise.all([loadPayouts(), loadEscrow()]);
  return { ...payouts, ...escrow };
}

async function loadPayouts(): Promise<Pick<ProofData, "payouts" | "payoutsError">> {
  const filter = payoutFilter();
  if (!filter) return { payouts: null, payoutsError: "unconfigured" };
  try {
    const history = await loadPayoutHistory();
    if (!history || (history.payouts.length === 0 && !history.complete)) {
      return { payouts: null, payoutsError: "unavailable" };
    }
    return { payouts: buildProofView(history, filter), payoutsError: null };
  } catch {
    return { payouts: null, payoutsError: "unavailable" };
  }
}

async function loadEscrow(): Promise<Pick<ProofData, "escrow" | "escrowError">> {
  if (!escrowConfigured()) return { escrow: null, escrowError: "unconfigured" };
  try {
    return { escrow: await readEscrowBalances(), escrowError: null };
  } catch {
    return { escrow: null, escrowError: "unavailable" };
  }
}
