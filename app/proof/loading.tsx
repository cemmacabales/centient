/** Shown while the first Horizon sync after a deploy reads the payout history. */
export default function ProofLoading() {
  return (
    <main className="min-h-dvh bg-surface">
      <div className="mx-auto max-w-4xl px-5 py-10">
        <h1 className="font-headline text-4xl font-extrabold tracking-tighter text-on-surface">Proof of payment</h1>
        <p className="mt-3 font-body text-on-surface-variant" role="status">
          Reading the payout history from the Stellar ledger…
        </p>
      </div>
    </main>
  );
}
