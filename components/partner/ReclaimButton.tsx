"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { signTransaction } from "@/lib/stellar/wallet";
import { WalletError } from "@/lib/stellar/wallet-errors";
import { shortHash, usdc } from "./format";

type Phase = "idle" | "confirm" | "building" | "signing" | "submitting";

/**
 * Take back everything not yet released (#251). The partner signs `reclaim` in
 * Varial; no Centient key is involved, and a queued tranche is cancelled.
 */
export default function ReclaimButton({ campaignId, account, escrowed }: { campaignId: string; account: string; escrowed: string }) {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ hash: string; explorer: string; returned: string; pending?: boolean } | null>(null);

  async function reclaim() {
    setError(null);
    setPhase("building");
    try {
      const built = await fetch(`/api/partner/campaigns/${campaignId}/reclaim`, { method: "POST" });
      const body = (await built.json()) as { xdr?: string; error?: string };
      if (!built.ok || !body.xdr) throw new Error(body.error === "CampaignClosed" ? "This campaign is already closed." : "Couldn't prepare the reclaim.");
      setPhase("signing");
      const signed = await signTransaction(body.xdr, account);
      setPhase("submitting");
      const sent = await fetch(`/api/partner/campaigns/${campaignId}/reclaim/submit`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ xdr: signed }),
      });
      const result = (await sent.json().catch(() => ({}))) as { hash?: string; explorer?: string; returned?: string; status?: string };
      if (!result.hash) throw new Error("The reclaim didn't go through. Nothing moved.");
      if (!sent.ok && result.status !== "unconfirmed") throw new Error("The reclaim failed on-chain, so nothing moved.");
      setDone({ hash: result.hash, explorer: result.explorer ?? "", returned: result.returned ?? "", pending: result.status === "unconfirmed" });
      setPhase("idle");
      router.refresh();
    } catch (e) {
      setPhase("idle");
      setError(e instanceof WalletError ? "Signing was cancelled in Varial. Nothing moved." : e instanceof Error ? e.message : "Something went wrong.");
    }
  }

  if (done) {
    return (
      <p className="rounded-2xl bg-primary-container/30 px-4 py-3 font-body text-sm text-on-surface">
        {done.pending
          ? "Sent. It isn't confirmed yet; check the transaction before trying again."
          : `${usdc(done.returned || "0")} USDC is back in your wallet.`}{" "}
        <a href={done.explorer} target="_blank" rel="noreferrer" className="font-mono text-primary underline">
          {shortHash(done.hash)}
        </a>
      </p>
    );
  }

  const busy = phase === "building" || phase === "signing" || phase === "submitting";
  return (
    <div className="flex flex-col gap-2">
      {phase === "confirm" ? (
        <div className="flex flex-wrap items-center gap-3">
          <span className="font-body text-sm text-on-surface">
            Take back {usdc(escrowed)} USDC and close this campaign?
          </span>
          <button type="button" onClick={reclaim} className="rounded-full bg-error px-4 py-2 font-body text-sm font-semibold text-on-error">
            Reclaim
          </button>
          <button type="button" onClick={() => setPhase("idle")} className="rounded-full px-4 py-2 font-body text-sm font-semibold text-on-surface-variant hover:bg-surface-container">
            Keep it
          </button>
        </div>
      ) : (
        <button
          type="button"
          disabled={busy}
          onClick={() => setPhase("confirm")}
          className="self-start rounded-full border border-outline-variant px-4 py-2 font-body text-sm font-semibold text-on-surface hover:bg-surface-container disabled:opacity-60"
        >
          {phase === "building" ? "Preparing…" : phase === "signing" ? "Sign in Varial…" : phase === "submitting" ? "Sending…" : "Reclaim unreleased USDC"}
        </button>
      )}
      {error && (
        <p role="alert" className="font-body text-sm text-error">
          {error}
        </p>
      )}
    </div>
  );
}
