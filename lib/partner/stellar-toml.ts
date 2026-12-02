// SEP-1 stellar.toml for centient.work (#245).
import { Keypair } from "@stellar/stellar-sdk";
import { networkPassphrase } from "@/lib/stellar/config";
import { sep10Config } from "@/lib/partner/sep10";

function quoted(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/**
 * The stellar.toml body (SEP-1, #245). Only public values: the network,
 * the SEP-10 endpoint and its signing key, the SEP-7 request-signing key, and
 * Centient's payout and reserve accounts.
 */
export function stellarToml(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const lines: string[] = [
    "# Centient: https://centient.work. Stellar testnet only.",
    `NETWORK_PASSPHRASE=${quoted(networkPassphrase())}`,
  ];

  let sep10 = null;
  try {
    sep10 = sep10Config(env);
  } catch {
    // A refused signing key isn't published; the sign-in endpoint answers 503.
  }
  if (sep10) {
    lines.push(`WEB_AUTH_ENDPOINT=${quoted(sep10.endpoint)}`);
    lines.push(`SIGNING_KEY=${quoted(sep10.keypair.publicKey())}`);
  }
  const sep7 = env.SEP7_SIGNING_SECRET?.trim();
  if (sep7 && sep10) {
    try {
      lines.push(`URI_REQUEST_SIGNING_KEY=${quoted(Keypair.fromSecret(sep7).publicKey())}`);
    } catch {
      // Malformed: leave it out rather than publish something wrong.
    }
  }

  const accounts = [env.STELLAR_PLATFORM_ACCOUNT, env.STELLAR_COLD_RESERVE_ACCOUNT]
    .map((a) => a?.trim())
    .filter((a): a is string => !!a && /^G[A-Z2-7]{55}$/.test(a));
  if (accounts.length) {
    lines.push("# The payout account, then the cold reserve.");
    lines.push(`ACCOUNTS=[${accounts.map(quoted).join(", ")}]`);
  }

  lines.push("", "[DOCUMENTATION]", 'ORG_NAME="Centient"', 'ORG_URL="https://centient.work"');
  return `${lines.join("\n")}\n`;
}
