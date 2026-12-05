"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { signTransaction } from "@/lib/stellar/wallet";
import { WalletError } from "@/lib/stellar/wallet-errors";
import { FUNDING_MESSAGES } from "@/lib/partner/funding-messages";
import { shortHash, usdc } from "./format";

type Phase = "idle" | "checking" | "signing" | "sending" | "pending" | "credited";

/**
 * Fund with Varial (#254): the server checks the wallet and builds `fund`,
 * Varial signs it, the server submits it. Shown as pending until the indexer
 * has credited it (#252).
 */
export default function FundButton({ campaignId, account, remaining }: { campaignId: string; account: string; remaining: string }) {
  const router = useRouter();
  const [amount, setAmount] = useState(usdc(remaining));
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [tx, setTx] = useState<{ hash: string; explorer: string; failed?: boolean } | null>(null);

  async function waitForCredit(hash: string) {
    for (let i = 0; i < 20; i += 1) {
      const res = await fetch(`/api/partner/campaigns/${campaignId}/fund?tx=${hash}`, { cache: "no-store" }).catch(() => null);
      const body = (await res?.json().catch(() => null)) as { status?: string } | null;
      if (body?.status === "credited") {
        setPhase("credited");
        router.refresh();
        return;
      }
      await new Promise((r) => setTimeout(r, 15_000));
    }
  }

  async function fund(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setPhase("checking");
    try {
      const built = await fetch(`/api/partner/campaigns/${campaignId}/fund`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ amount }),
      });
      const body = (await built.json()) as { xdr?: string; error?: string };
      if (!built.ok || !body.xdr) {
        throw new Error(FUNDING_MESSAGES[body.error as keyof typeof FUNDING_MESSAGES] ?? FUNDING_MESSAGES.failed);
      }
      setPhase("signing");
      const signed = await signTransaction(body.xdr, account);
      setPhase("sending");
      const sent = await fetch(`/api/partner/campaigns/${campaignId}/fund/submit`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ xdr: signed, amount }),
      });
      const result = (await sent.json().catch(() => ({}))) as { hash?: string; explorer?: string; status?: string; error?: string };
      if (!result.hash) throw new Error(FUNDING_MESSAGES.failed);
      if (!sent.ok && result.status !== "unconfirmed") {
        // A transaction that failed on-chain moved nothing; say so, with its hash.
        setTx({ hash: result.hash, explorer: result.explorer ?? "", failed: true });
        setPhase("idle");
        return;
      }
      setTx({ hash: result.hash, explorer: result.explorer ?? "" });
      if (result.status === "credited") {
        setPhase("credited");
        router.refresh();
      } else {
        setPhase("pending");
        void waitForCredit(result.hash);
      }
    } catch (e) {
      setPhase("idle");
      setError(e instanceof WalletError ? FUNDING_MESSAGES.rejected : e instanceof Error ? e.message : FUNDING_MESSAGES.failed);
    }
  }

  if (tx) {
    return (
      <p className="rounded-2xl bg-primary-container/30 px-4 py-3 font-body text-sm text-on-surface">
        {tx.failed
          ? "The transaction failed on-chain, so nothing moved."
          : phase === "credited"
            ? "Funded and credited."
            : "Sent. Waiting for it to confirm and be credited; don't fund again until it is."}{" "}
        <a href={tx.explorer} target="_blank" rel="noreferrer" className="font-mono text-primary underline">
          {shortHash(tx.hash)}
        </a>
      </p>
    );
  }

  const busy = phase !== "idle";
  return (
    <form onSubmit={fund} className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <label className="sr-only" htmlFor={`fund-${campaignId}`}>
          Amount in USDC
        </label>
        <input
          id={`fund-${campaignId}`}
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          inputMode="decimal"
          pattern="[0-9]+(\.[0-9]{1,7})?"
          required
          disabled={busy}
          className="w-28 rounded-full bg-surface-container px-4 py-2 font-body text-sm tabular-nums text-on-surface outline-none focus:ring-2 focus:ring-primary"
        />
        <button type="submit" disabled={busy} className="rounded-full bg-primary px-5 py-2 font-body text-sm font-bold text-on-primary disabled:opacity-60">
          {phase === "checking" ? "Checking your wallet…" : phase === "signing" ? "Sign in Varial…" : phase === "sending" ? "Sending…" : "Fund with Varial"}
        </button>
      </div>
      {error && (
        <p role="alert" className="font-body text-sm text-error">
          {error}
        </p>
      )}
    </form>
  );
}
