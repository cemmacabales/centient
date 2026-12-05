"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

const ERRORS: Record<string, string> = {
  invalid_name: "Give the campaign a name (up to 80 characters).",
  invalid_budget: "The budget must be a USDC amount above 0.",
  invalid_cap: "The tranche cap must be above 0 and no more than the budget.",
  escrow_unconfigured: "The escrow isn't set up on this deployment yet.",
};

/** Create a campaign (#251). Funding it into the escrow is the next step (#254). */
export default function CreateCampaignForm() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    const res = await fetch("/api/partner/campaigns", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: form.get("name"), budget: form.get("budget"), trancheCap: form.get("trancheCap") }),
    }).catch(() => null);
    setBusy(false);
    if (!res?.ok) {
      const body = (await res?.json().catch(() => null)) as { error?: string } | null;
      setError(ERRORS[body?.error ?? ""] ?? "Couldn't create the campaign. Try again.");
      return;
    }
    event.currentTarget?.reset();
    router.refresh();
  }

  const field = "w-full rounded-2xl bg-surface-container px-4 py-3 font-body text-sm text-on-surface outline-none focus:ring-2 focus:ring-primary";
  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4 rounded-3xl bg-surface-container-lowest p-6">
      <h2 className="font-headline text-lg font-bold tracking-tight text-on-surface">New campaign</h2>
      <label className="flex flex-col gap-1.5 font-body text-sm text-on-surface-variant">
        Name
        <input name="name" required maxLength={80} placeholder="Product photo labels, December" className={field} />
      </label>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="flex flex-col gap-1.5 font-body text-sm text-on-surface-variant">
          Budget (USDC)
          <input name="budget" required inputMode="decimal" pattern="[0-9]+(\.[0-9]{1,7})?" placeholder="50" className={field} />
        </label>
        <label className="flex flex-col gap-1.5 font-body text-sm text-on-surface-variant">
          Largest tranche (USDC)
          <input name="trancheCap" required inputMode="decimal" pattern="[0-9]+(\.[0-9]{1,7})?" placeholder="10" className={field} />
        </label>
      </div>
      <p className="font-body text-xs leading-relaxed text-on-surface-variant">
        Centient can release at most one tranche a day, never above this cap, and each one waits 24 hours, in public,
        before it moves. You can take back everything not yet released at any time.
      </p>
      {error && (
        <p role="alert" className="rounded-2xl bg-error-container px-4 py-3 font-body text-sm text-on-error-container">
          {error}
        </p>
      )}
      <button
        type="submit"
        disabled={busy}
        className="self-start rounded-full bg-primary px-6 py-3 font-headline text-sm font-bold text-on-primary disabled:opacity-60"
      >
        {busy ? "Creating…" : "Create campaign"}
      </button>
    </form>
  );
}
