// Fund with Varial on testnet, through the dashboard's own routes (#254).
//
//   DATABASE_URL=<local test db> ESCROW_FUNDER_SECRET=$(stellar keys show centient-partner-test) \
//   ESCROW_CONTRACT_ID=C… ESCROW_PARTNER_FUNDING=on STELLAR_NETWORK=testnet npm run partner:funding-check
//
// Refusals first, each leaving no partial state: a wallet with no USDC
// trustline, too little USDC, and an envelope the wallet didn't sign (a
// rejected signature). Then the real thing: the server builds `fund`, the
// wallet signs it (a local key stands in for Varial), the server submits it and
// the indexer credits it once. A second index run credits nothing. Finally the
// partner reclaims, so the test USDC goes home.
import { NextRequest } from "next/server";
import { Keypair, TransactionBuilder } from "@stellar/stellar-sdk";
import { explorerUrl, networkPassphrase, unitsToUsdcString } from "@/lib/stellar/config";
import { readBalance } from "@/lib/stellar/escrow";
import { indexEscrowEvents } from "@/lib/stellar/escrow/indexer";
import { createRpcTransport, rpcUrl } from "@/lib/stellar/rpc";
import { signPartnerToken } from "@/lib/partner/session";
import { POST as CREATE } from "@/app/api/partner/campaigns/route";
import { POST as BUILD_FUND, GET as FUND_STATUS } from "@/app/api/partner/campaigns/[id]/fund/route";
import { POST as SUBMIT_FUND } from "@/app/api/partner/campaigns/[id]/fund/submit/route";
import { POST as BUILD_RECLAIM } from "@/app/api/partner/campaigns/[id]/reclaim/route";
import { POST as SUBMIT_RECLAIM } from "@/app/api/partner/campaigns/[id]/reclaim/submit/route";
import prisma from "@/lib/prisma";

let failures = 0;
function check(what: string, ok: boolean, detail: string) {
  if (!ok) failures += 1;
  console.log(`${ok ? "✓" : "✗"} ${what} — ${detail}`);
}

async function headersFor(account: string) {
  const token = await signPartnerToken({ account, nonce: `check-${account}-${Date.now()}`, issuer: "funding-check" });
  return { authorization: `Bearer ${token}`, "content-type": "application/json" };
}

async function create(headers: Record<string, string>, budget: string) {
  const res = await CREATE(
    new NextRequest("http://localhost/api/partner/campaigns", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "Funding check", budget, trancheCap: "0.1" }),
    }),
    undefined,
  );
  return ((await res.json()) as { id: string }).id;
}

const url = (id: string, tail: string) => `http://localhost/api/partner/campaigns/${id}/${tail}`;

async function main() {
  const host = new URL(process.env.DATABASE_URL ?? "postgres://x").hostname;
  if (host !== "localhost" && host !== "127.0.0.1") throw new Error("run against a local test database");
  const partner = Keypair.fromSecret(process.env.ESCROW_FUNDER_SECRET!.trim());
  const headers = await headersFor(partner.publicKey());
  const contractId = process.env.ESCROW_CONTRACT_ID!;
  await prisma.escrowIndexCursor.deleteMany({ where: { contractId } });
  const latest = (await createRpcTransport(rpcUrl(), 30_000).getLatestLedger()).sequence;
  process.env.ESCROW_INDEX_START_LEDGER = String(latest - 10);

  // 1. No trustline: a brand-new testnet wallet.
  const fresh = Keypair.random();
  await fetch(`https://friendbot.stellar.org/?addr=${fresh.publicKey()}`);
  const freshHeaders = await headersFor(fresh.publicKey());
  const freshId = await create(freshHeaders, "10");
  const r1 = await BUILD_FUND(new NextRequest(url(freshId, "fund"), { method: "POST", headers: freshHeaders, body: JSON.stringify({ amount: "1" }) }), { params: Promise.resolve({ id: freshId }) });
  check("a wallet with no USDC trustline is refused", r1.status === 409, `${r1.status} ${JSON.stringify(await r1.json())}`);

  // 2. Too little USDC.
  const id = await create(headers, "1000");
  const ctx = { params: Promise.resolve({ id }) };
  const r2 = await BUILD_FUND(new NextRequest(url(id, "fund"), { method: "POST", headers, body: JSON.stringify({ amount: "999" }) }), ctx);
  check("too little USDC is refused", r2.status === 409, `${r2.status} ${JSON.stringify(await r2.json())}`);

  // 3. Rejected signature: the wallet never signs; the unsigned envelope is refused.
  const built = (await (await BUILD_FUND(new NextRequest(url(id, "fund"), { method: "POST", headers, body: JSON.stringify({ amount: "0.25" }) }), ctx)).json()) as { xdr: string };
  const r3 = await SUBMIT_FUND(new NextRequest(url(id, "fund/submit"), { method: "POST", headers, body: JSON.stringify({ xdr: built.xdr, amount: "0.25" }) }), ctx);
  check("an envelope the wallet didn't sign is refused", r3.status === 400, `${r3.status} ${JSON.stringify(await r3.json())}`);
  const untouched = await prisma.escrowEvent.count({ where: { contractId, campaign: id } });
  let notFunded = false;
  try {
    await readBalance(id);
  } catch {
    notFunded = true;
  }
  check("no partial state after the refusals", untouched === 0 && notFunded, `escrow events ${untouched}, campaign on-chain: ${notFunded ? "none" : "exists"}`);

  // 4. The real fund: build → wallet signs → submit → credited once.
  const again = (await (await BUILD_FUND(new NextRequest(url(id, "fund"), { method: "POST", headers, body: JSON.stringify({ amount: "0.25" }) }), ctx)).json()) as { xdr: string };
  const tx = TransactionBuilder.fromXDR(again.xdr, networkPassphrase());
  tx.sign(partner); // Varial's part
  const sent = await SUBMIT_FUND(new NextRequest(url(id, "fund/submit"), { method: "POST", headers, body: JSON.stringify({ xdr: tx.toXDR(), amount: "0.25" }) }), ctx);
  const s = (await sent.json()) as { hash?: string; status?: string };
  check("the Varial-signed fund lands", sent.ok && !!s.hash, `${sent.status} tx ${s.hash}\n    ${explorerUrl()}/tx/${s.hash}`);
  let status = s.status;
  for (let i = 0; i < 6 && status !== "credited"; i += 1) {
    await new Promise((r) => setTimeout(r, 5_000));
    await indexEscrowEvents({ contractId, rpc: createRpcTransport(rpcUrl(), 30_000) });
    status = ((await (await FUND_STATUS(new NextRequest(`${url(id, "fund")}?tx=${s.hash}`, { headers }), ctx)).json()) as { status: string }).status;
  }
  const events = await prisma.escrowEvent.findMany({ where: { contractId, campaign: id, txHash: s.hash } });
  check("the indexer credited it once", status === "credited" && events.length === 1, `status ${status}, ${events.length} event row(s) ${events.map((e) => e.id).join(", ")}`);
  const replay = await indexEscrowEvents({ contractId, rpc: createRpcTransport(rpcUrl(), 30_000) });
  const credit = await prisma.escrowCampaignCredit.findUnique({ where: { contractId_campaign: { contractId, campaign: id } } });
  check("another index run credits 0", replay.recorded === 0 && credit?.funded === 2_500_000n, `recorded ${replay.recorded}, credited ${unitsToUsdcString(credit?.funded ?? 0n)} USDC`);
  const onChain = await readBalance(id);
  check("balance() shows the same amount", onChain.escrowed === 2_500_000n, `escrowed ${unitsToUsdcString(onChain.escrowed)}`);

  // 5. Send it home.
  const rb = (await (await BUILD_RECLAIM(new NextRequest(url(id, "reclaim"), { method: "POST", headers }), ctx)).json()) as { xdr: string };
  const rtx = TransactionBuilder.fromXDR(rb.xdr, networkPassphrase());
  rtx.sign(partner);
  const rs = (await (await SUBMIT_RECLAIM(new NextRequest(url(id, "reclaim/submit"), { method: "POST", headers, body: JSON.stringify({ xdr: rtx.toXDR() }) }), ctx)).json()) as { hash?: string };
  console.log(`  reclaimed, tx ${rs.hash}`);

  console.log(failures === 0 ? "ok: funding checks passed" : `${failures} check(s) failed`);
  if (failures) process.exit(1);
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.stack : error);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
