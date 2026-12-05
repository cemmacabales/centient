"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

type Outcome = { kind: "ok" | "error"; text: string; hash?: string };

const EXPLORER = process.env.NEXT_PUBLIC_EXPLORER_URL ?? "https://stellar.expert/explorer/testnet";

async function post(path: string, body?: unknown): Promise<Outcome> {
  const res = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as { message?: string; error?: string; hash?: string; noop?: boolean };
  // 202: sent, not confirmed yet. It may still land; never report it as done.
  if (res.status === 202) return { kind: "error", text: data.message ?? "Sent, not confirmed yet. Check the hash before trying again.", hash: data.hash };
  if (res.ok && data.noop) return { kind: "ok", text: data.message ?? "Nothing to do." };
  if (res.ok) return { kind: "ok", text: "Confirmed on testnet.", hash: data.hash };
  return { kind: "error", text: data.message ?? data.error ?? `Failed (${res.status})`, hash: data.hash };
}

export default function EscrowActions({
  id,
  status,
  hasQueued,
  linked,
}: {
  id: string;
  status: "not_funded" | "funded" | "closed";
  hasQueued: boolean;
  linked: boolean;
}) {
  const router = useRouter();
  const [amount, setAmount] = useState("");
  const [campaignId, setCampaignId] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);

  async function run(label: string, path: string, body?: unknown) {
    setBusy(label);
    setOutcome(null);
    try {
      setOutcome(await post(path, body));
      router.refresh();
    } finally {
      setBusy(null);
    }
  }

  const base = `/api/admin/escrow/${id}`;
  return (
    <div className="mt-4 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {status === "funded" && !hasQueued && linked && (
          <form
            className="flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void run("queue", `${base}/queue`, { amount });
            }}
          >
            <label className="sr-only" htmlFor={`amount-${id}`}>Tranche in USDC</label>
            <input
              id={`amount-${id}`}
              inputMode="decimal"
              placeholder="Tranche (USDC)"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="w-36 rounded-lg border border-outline-variant bg-surface px-3 py-2 text-sm"
            />
            <button
              type="submit"
              disabled={busy !== null || !amount}
              className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-on-primary disabled:opacity-50"
            >
              {busy === "queue" ? "Signing…" : "Queue tranche"}
            </button>
          </form>
        )}
        {status !== "closed" && (
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => {
              if (window.confirm("Refund everything unreleased to the partner and close this campaign?")) {
                void run("refund", `${base}/refund`);
              }
            }}
            className="rounded-lg border border-outline-variant px-4 py-2 text-sm font-semibold text-on-surface disabled:opacity-50"
          >
            {busy === "refund" ? "Signing…" : "Refund to funder"}
          </button>
        )}
      </div>
      {!linked && (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void run("link", `${base}/link`, { campaignId });
          }}
        >
          <label className="sr-only" htmlFor={`link-${id}`}>Centient campaign id</label>
          <input
            id={`link-${id}`}
            placeholder="Centient campaign id"
            value={campaignId}
            onChange={(e) => setCampaignId(e.target.value)}
            className="w-80 rounded-lg border border-outline-variant bg-surface px-3 py-2 font-mono text-xs"
          />
          <button
            type="submit"
            disabled={busy !== null || !campaignId}
            className="rounded-lg border border-outline-variant px-4 py-2 text-sm font-semibold text-on-surface disabled:opacity-50"
          >
            Link
          </button>
        </form>
      )}
      {outcome && (
        <p role="status" className={`text-sm ${outcome.kind === "ok" ? "text-on-surface" : "text-error"}`}>
          {outcome.text}{" "}
          {outcome.hash && (
            <a className="font-mono text-primary hover:underline" href={`${EXPLORER}/tx/${outcome.hash}`} target="_blank" rel="noreferrer">
              {outcome.hash.slice(0, 10)}…
            </a>
          )}
        </p>
      )}
    </div>
  );
}
