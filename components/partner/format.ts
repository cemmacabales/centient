/** USDC units (7 decimals) as a short display amount: "12.5", "0.1". */
export function usdc(units: string | bigint): string {
  const n = BigInt(units);
  const whole = n / 10_000_000n;
  const frac = (n < 0n ? -n : n) % 10_000_000n;
  const decimals = frac.toString().padStart(7, "0").replace(/0+$/, "");
  return decimals ? `${whole}.${decimals}` : `${whole}`;
}

/** "Tue 1 Dec, 14:05" in the viewer's own time zone. */
export function when(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function shortHash(hash: string): string {
  return `${hash.slice(0, 8)}…${hash.slice(-6)}`;
}
