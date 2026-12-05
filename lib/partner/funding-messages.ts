// What a partner sees when funding is refused (#254). Client-safe: no server imports.
export type FundingRefusal =
  | "funding_off"
  | "invalid_amount"
  | "above_budget"
  | "campaign_closed"
  | "no_account"
  | "no_trustline"
  | "insufficient_usdc";

export const FUNDING_MESSAGES: Record<FundingRefusal | "rejected" | "failed", string> = {
  funding_off: "Funding isn't switched on yet.",
  invalid_amount: "Enter a USDC amount above 0, with at most 7 decimal places.",
  above_budget: "That's more than this campaign's remaining budget.",
  campaign_closed: "This campaign is closed. Create a new one to fund again.",
  no_account: "This wallet isn't on Stellar testnet yet. Fund it with testnet XLM first.",
  no_trustline: "This wallet can't hold USDC yet. Add a USDC trustline in Varial, then try again.",
  insufficient_usdc: "This wallet doesn't have enough USDC for that amount.",
  rejected: "Signing was cancelled in Varial. Nothing moved.",
  failed: "The funding didn't go through. Nothing moved.",
};
