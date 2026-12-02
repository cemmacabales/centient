// The browser half of SEP-10 partner sign-in (#245): connect Varial, fetch a
// challenge for that wallet, sign it, exchange it for a session.
import { WalletError } from "@/lib/stellar/wallet-errors";

export interface PartnerWallet {
  connect(): Promise<{ address: string }>;
  signTransaction(xdr: string, expectedAddress: string): Promise<string>;
}

export type PartnerSignInResult =
  | { ok: true; account: string }
  | { ok: false; reason: PartnerSignInFailure };

export type PartnerSignInFailure =
  | "wallet_cancelled"
  | "wallet_unavailable"
  | "unconfigured"
  | "rate_limited"
  | "refused"
  | "network";

export const PARTNER_SIGN_IN_MESSAGES: Record<PartnerSignInFailure, string> = {
  wallet_cancelled: "Signing was cancelled in Varial. Try again when you're ready.",
  wallet_unavailable: "Varial isn't available in this browser. Install the extension, then try again.",
  unconfigured: "Partner sign-in isn't switched on here yet.",
  rate_limited: "Too many attempts. Wait a minute, then try again.",
  refused: "That signature wasn't accepted. Make sure Varial is on testnet and try again.",
  network: "Couldn't reach Centient. Check your connection and try again.",
};

function failure(status: number): PartnerSignInFailure {
  if (status === 503) return "unconfigured";
  if (status === 429) return "rate_limited";
  if (status === 401 || status === 400) return "refused";
  return "network";
}

export async function signInPartner(
  wallet: PartnerWallet,
  onPhase: (phase: "connecting" | "signing" | "verifying") => void = () => {},
  fetcher: typeof fetch = fetch,
): Promise<PartnerSignInResult> {
  try {
    onPhase("connecting");
    const { address } = await wallet.connect();

    const challenge = await fetcher(`/api/partner/auth?account=${encodeURIComponent(address)}`, {
      cache: "no-store",
    });
    if (!challenge.ok) return { ok: false, reason: failure(challenge.status) };
    const { transaction } = (await challenge.json()) as { transaction: string };

    onPhase("signing");
    const signed = await wallet.signTransaction(transaction, address);

    onPhase("verifying");
    const session = await fetcher("/api/partner/auth", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ transaction: signed }),
    });
    if (!session.ok) return { ok: false, reason: failure(session.status) };
    return { ok: true, account: address };
  } catch (error) {
    if (error instanceof WalletError) {
      return {
        ok: false,
        reason: error.code === "cancelled" || error.code === "rejected" ? "wallet_cancelled" : "wallet_unavailable",
      };
    }
    return { ok: false, reason: "network" };
  }
}
