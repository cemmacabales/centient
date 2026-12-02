"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { connect, signTransaction } from "@/lib/stellar/wallet";
import { PARTNER_SIGN_IN_MESSAGES, signInPartner } from "@/lib/partner/sign-in-client";

type Phase = "idle" | "connecting" | "signing" | "verifying";

const BUTTON_LABEL: Record<Phase, string> = {
  idle: "Sign in with Varial",
  connecting: "Connecting to Varial…",
  signing: "Approve the sign-in in Varial…",
  verifying: "Checking your signature…",
};

/** SEP-10 sign-in for campaign partners (#245): one Varial signature, no password. */
export default function PartnerSignIn() {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);

  async function start() {
    setError(null);
    const result = await signInPartner({ connect, signTransaction }, setPhase);
    if (result.ok) {
      router.replace("/partner");
      router.refresh();
      return;
    }
    setPhase("idle");
    setError(PARTNER_SIGN_IN_MESSAGES[result.reason]);
  }

  const busy = phase !== "idle";
  return (
    <div className="flex flex-col gap-4">
      <button
        type="button"
        onClick={start}
        disabled={busy}
        className="w-full rounded-full bg-primary px-6 py-3 font-headline text-sm font-bold text-on-primary transition-opacity disabled:opacity-60"
      >
        {BUTTON_LABEL[phase]}
      </button>
      <p className="font-body text-xs leading-relaxed text-on-surface-variant">
        Use the wallet you&rsquo;ll fund campaigns from. Varial asks you to sign a sign-in
        challenge; it moves no money and costs no fee.
      </p>
      {error && (
        <p role="alert" className="rounded-2xl bg-error-container px-4 py-3 font-body text-sm text-on-error-container">
          {error}
        </p>
      )}
    </div>
  );
}
