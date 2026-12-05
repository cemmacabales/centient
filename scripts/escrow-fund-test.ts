// A test `fund` into the campaign escrow through the app's own client (#247).
//
//   ESCROW_FUNDER_SECRET=$(stellar keys show centient-partner) \
//   ESCROW_CONTRACT_ID=C… STELLAR_USDC_ISSUER=G… \
//     npm run escrow:fund-test -- --amount 1 --cap 0.5 [--campaign <uuid>]
//
// It runs the same path the partner dashboard will: simulate → sign → send →
// poll getTransaction, through lib/stellar/escrow. Then it reads `balance` back
// and checks that `escrowed` grew by exactly the USDC moved.
//
// Testnet only (D-7). The funder is a partner test wallet, never a payout
// signer; the secret comes from the environment and is never printed.
import { randomUUID } from "node:crypto";
import { contract, Keypair } from "@stellar/stellar-sdk";
import { explorerUrl, networkPassphrase, stellarNetwork, usdcToUnits, unitsToUsdcString } from "@/lib/stellar/config";
import { escrowContractId, fundCampaign, readCampaign, usdcSacId } from "@/lib/stellar/escrow";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  if (stellarNetwork() !== "testnet") throw new Error("escrow fund test runs on testnet only (D-7)");

  const secret = process.env.ESCROW_FUNDER_SECRET?.trim();
  if (!secret) throw new Error("set ESCROW_FUNDER_SECRET to the partner test wallet's secret");
  const funder = Keypair.fromSecret(secret);
  if (funder.publicKey() === process.env.STELLAR_PLATFORM_ACCOUNT?.trim()) {
    throw new Error("the funder must be a partner wallet, not the payout account");
  }

  const campaign = arg("campaign") ?? randomUUID();
  const amount = usdcToUnits(arg("amount") ?? "1");
  const trancheCap = usdcToUnits(arg("cap") ?? arg("amount") ?? "1");
  const contractId = escrowContractId();

  console.log(`escrow    ${contractId}`);
  console.log(`USDC SAC  ${usdcSacId()}`);
  console.log(`funder    ${funder.publicKey()}`);
  console.log(`campaign  ${campaign}`);

  const before = (await readCampaign(campaign))?.funded ?? 0n;
  const { signTransaction } = contract.basicNodeSigner(funder, networkPassphrase());
  const sent = await fundCampaign({
    campaign,
    funder: funder.publicKey(),
    amount,
    trancheCap,
    signTransaction,
  });

  const after = await readCampaign(campaign);
  if (!after) throw new Error("campaign not found after funding");
  const moved = after.funded - before;

  console.log(`fund tx   ${sent.hash} (ledger ${sent.ledger})`);
  console.log(`          ${explorerUrl()}/tx/${sent.hash}`);
  console.log(`balance   escrowed ${unitsToUsdcString(sent.result.escrowed)} USDC, released ${unitsToUsdcString(sent.result.released)} USDC`);
  console.log(`cap       ${unitsToUsdcString(after.tranche_cap)} USDC`);

  if (moved !== amount) {
    throw new Error(`funded grew by ${moved} units, expected ${amount}`);
  }
  console.log(`ok: escrow holds the ${unitsToUsdcString(amount)} USDC moved`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
