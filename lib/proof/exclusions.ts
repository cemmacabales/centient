// The proof page's published exclusion list (#262).
//
// Wallets that are Centient's own team, QA, demo or fixture accounts are left
// off the public proof page, so it shows payouts to contributors only. The
// starting list is the "Excluded" tab of the real-users proof sheet (owner's
// rulings, 20 Oct 2026), plus wallets identified since. Every entry names a
// category and a reason, and the page publishes the whole list with each
// wallet's excluded total, so the page's numbers plus the excluded numbers add
// up to Horizon's.
//
// Add a wallet here (reviewed in a PR) or, for a quick fix before a deploy,
// through `PROOF_EXCLUDED_WALLETS` (comma-separated G… addresses, category
// "other"). Never put a person's name in a reason: this list is public.
import { StrKey } from "@stellar/stellar-sdk";

export type ExclusionCategory = "team" | "qa" | "demo" | "test" | "other";

export interface ProofExclusion {
  wallet: string;
  category: ExclusionCategory;
  reason: string;
}

export const PROOF_EXCLUSIONS: readonly ProofExclusion[] = [
  // From the real-users proof sheet's Excluded tab (owner's rulings, 2026-10-20).
  {
    wallet: "GCCPP4MMUGGOOAO72HG6C57OV4ATWZPCLEFLNK6SHFCGY65PDM3BUAFE",
    category: "qa",
    reason: "QA fixture wallet (D3 retest)",
  },
  {
    wallet: "GCKXYK6NPLT52NFVE4ABSXWXLAPSLJKCJ2T2HZS76RSNZZHGTSU3DD2S",
    category: "qa",
    reason: "QA fixture wallet (D3)",
  },
  {
    wallet: "GDVE56HFO7CAMUXHAF7FIMCEJ4GOKFGTM3JHCI6MUX3VTFPWWKU32WBR",
    category: "demo",
    reason: "D4 demo-video wallet",
  },
  {
    wallet: "GC5R6UJKVFWO53BR5GOL6AIN6F7ETAKCXFRGUEPYSJWVYVPGRHTOZBAK",
    category: "qa",
    reason: "QA tester's wallet",
  },
  {
    wallet: "GDRCMB7PUW2ZHZKAWJXETL52L6GCRDNAHHVQU2EJBXPMKJGWFDXSDGPS",
    category: "team",
    reason: "Team wallet",
  },
  {
    wallet: "GAGBYMLMWVUU4HGREGSBA3L6PHDEPK4BK7VKAQKAMV53TR7BFM33QBIN",
    category: "demo",
    reason: "Builder Showcase rehearsal wallet",
  },
  {
    wallet: "GDGDREFBKIWRCLPDJXWDZZOZJVL4OVUHOPSJZZO5V7LOAWS7OWADQZPH",
    category: "other",
    reason: "Second wallet of a tester counted under another wallet",
  },
  // Identified since the sheet (Month 2).
  {
    wallet: "GBIUGOO7HN3CLNV4JZ7PU25G6UVV74IQLT5NOJ3YYMSOFUEITIKCIYCZ",
    category: "team",
    reason: "Team wallet (Week 2 escrow recording)",
  },
  {
    wallet: "GB42MAIQEN3HXQ5TH5QN2QQCWUGG6IELN3P6K66XIXKBUC3DKD7RPEMN",
    category: "test",
    reason: "Throwaway contributor for the Week 2 escrow pilot (#266)",
  },
  {
    wallet: "GD73KRWNMHED2G7KFQO6PCBLNWV2ZWMZ4LYEUE5Y5SFMAHNOUUE6VD66",
    category: "test",
    reason: "Throwaway contributor for the Week 2 escrow pilot (#266)",
  },
  {
    wallet: "GDEJAKK32AE34YGUOVV5CHFAY6CATOQRVU6KXXPWMHLMT2PE7HHMWR5A",
    category: "test",
    reason: "Throwaway contributor for the Week 2 escrow pilot (#266)",
  },
];

type Env = Readonly<Record<string, string | undefined>>;

/**
 * The full exclusion list: the published entries plus any valid address in
 * `PROOF_EXCLUDED_WALLETS` that isn't already listed. Invalid entries are
 * ignored, never treated as a wildcard.
 */
export function proofExclusions(env: Env = process.env): ProofExclusion[] {
  const list = [...PROOF_EXCLUSIONS];
  const seen = new Set(list.map((e) => e.wallet));
  for (const raw of (env.PROOF_EXCLUDED_WALLETS ?? "").split(",")) {
    const wallet = raw.trim();
    if (!wallet || seen.has(wallet) || !StrKey.isValidEd25519PublicKey(wallet)) continue;
    seen.add(wallet);
    list.push({ wallet, category: "other", reason: "Excluded by deployment setting" });
  }
  return list;
}
