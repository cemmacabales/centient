import { NextResponse } from "next/server";
import { checkSignerSets } from "@/lib/stellar/signer-monitor";

export const dynamic = "force-dynamic";

/**
 * Public signer-set check (#249): whether the payout account and the cold
 * reserve still match their approved signer baselines, read through Stellar RPC.
 * Signers and thresholds are public on the ledger, so nothing here is secret.
 * 503 unless every configured account is "ok", so an uptime check can watch it.
 */
export async function GET() {
  const checks = await checkSignerSets();
  const configured = checks.filter((check) => check.status !== "unconfigured");
  const ok = configured.length > 0 && configured.every((check) => check.status === "ok");
  return NextResponse.json(
    { status: ok ? "ok" : "attention", checkedAt: new Date().toISOString(), accounts: checks },
    { status: ok ? 200 : 503, headers: { "Cache-Control": "no-store" } },
  );
}
