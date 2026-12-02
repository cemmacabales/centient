// The partner dashboard's journey on testnet, through its own routes (#251).
//
//   DATABASE_URL=<local test db> ESCROW_FUNDER_SECRET=$(stellar keys show centient-partner-test) \
//   ESCROW_CONTRACT_ID=C… STELLAR_NETWORK=testnet npm run partner:dashboard-check
//
// With a SEP-10 session for the partner test wallet: create a campaign, fund it
// (the #254 step, done here with the app's client), read it back and check the
// amounts against the contract's balance(), then reclaim it the way the
// dashboard does: the server builds the reclaim, the wallet signs it (a local
// key stands in for Varial), the server submits it. Prints the tx hashes.
import { NextRequest } from "next/server";
import { contract, Keypair, TransactionBuilder } from "@stellar/stellar-sdk";
import { explorerUrl, networkPassphrase, unitsToUsdcString, usdcToUnits } from "@/lib/stellar/config";
import { fundCampaign, readBalance } from "@/lib/stellar/escrow";
import { signPartnerToken } from "@/lib/partner/session";
import { GET as LIST, POST as CREATE } from "@/app/api/partner/campaigns/route";
import { POST as BUILD } from "@/app/api/partner/campaigns/[id]/reclaim/route";
import { POST as SUBMIT } from "@/app/api/partner/campaigns/[id]/reclaim/submit/route";
import prisma from "@/lib/prisma";

async function main() {
  const host = new URL(process.env.DATABASE_URL ?? "postgres://x").hostname;
  if (host !== "localhost" && host !== "127.0.0.1") throw new Error("run against a local test database");
  const secret = process.env.ESCROW_FUNDER_SECRET?.trim();
  if (!secret) throw new Error("set ESCROW_FUNDER_SECRET");
  const partner = Keypair.fromSecret(secret);
  const token = await signPartnerToken({ account: partner.publicKey(), nonce: `check-${Date.now()}`, issuer: "dashboard-check" });
  const auth = { authorization: `Bearer ${token}`, "content-type": "application/json" };

  // 1. Create.
  const created = await CREATE(
    new NextRequest("http://localhost/api/partner/campaigns", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ name: "Dashboard check", budget: "0.5", trancheCap: "0.1" }),
    }),
    undefined,
  );
  const { id } = (await created.json()) as { id: string };
  console.log(`created   campaign ${id} (${created.status})`);

  // 2. Fund (F7's step).
  const { signTransaction } = contract.basicNodeSigner(partner, networkPassphrase());
  const fund = await fundCampaign({ campaign: id, funder: partner.publicKey(), amount: usdcToUnits("0.2"), trancheCap: usdcToUnits("0.1"), signTransaction });
  console.log(`funded    0.2 USDC, tx ${fund.hash}\n          ${explorerUrl()}/tx/${fund.hash}`);

  // 3. The dashboard's view vs the contract.
  const list = (await (await LIST(new NextRequest("http://localhost/api/partner/campaigns", { headers: auth }), undefined)).json()) as {
    campaigns: Array<{ id: string; status: string; escrowed: string; released: string; queued: string }>;
  };
  const view = list.campaigns.find((c) => c.id === id)!;
  const chain = await readBalance(id);
  console.log(`dashboard ${view.status}: escrowed ${unitsToUsdcString(BigInt(view.escrowed))}, released ${unitsToUsdcString(BigInt(view.released))}, queued ${unitsToUsdcString(BigInt(view.queued))}`);
  console.log(`balance() escrowed ${unitsToUsdcString(chain.escrowed)}, released ${unitsToUsdcString(chain.released)}`);
  if (BigInt(view.escrowed) !== chain.escrowed || BigInt(view.released) !== chain.released) throw new Error("dashboard and contract disagree");

  // 4. Reclaim, as the dashboard does it.
  const ctx = { params: Promise.resolve({ id }) };
  const built = (await (await BUILD(new NextRequest(`http://localhost/api/partner/campaigns/${id}/reclaim`, { method: "POST", headers: auth }), ctx)).json()) as { xdr: string };
  const tx = TransactionBuilder.fromXDR(built.xdr, networkPassphrase());
  tx.sign(partner); // Varial's part
  const res = await SUBMIT(
    new NextRequest(`http://localhost/api/partner/campaigns/${id}/reclaim/submit`, { method: "POST", headers: auth, body: JSON.stringify({ xdr: tx.toXDR() }) }),
    ctx,
  );
  const sent = (await res.json()) as { hash?: string; returned?: string; explorer?: string; error?: string };
  if (!res.ok || !sent.hash) throw new Error(`reclaim failed: ${res.status} ${JSON.stringify(sent)}`);
  console.log(`reclaimed ${unitsToUsdcString(BigInt(sent.returned ?? "0"))} USDC, tx ${sent.hash}\n          ${sent.explorer}`);
  const after = await readBalance(id);
  console.log(`balance() after: escrowed ${unitsToUsdcString(after.escrowed)}`);
  if (after.escrowed !== 0n) throw new Error("escrow still holds funds");
  console.log("ok: create → fund → amounts from balance() → reclaim through Varial-style signing");
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
