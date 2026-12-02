// SEP-10 partner sign-in, checked as a wallet would do it (#245).
//
//   ESCROW_FUNDER_SECRET=$(stellar keys show centient-partner-test) \
//     npm run partner:sep10-check -- --url https://centient.work
//
// Reads /.well-known/stellar.toml, takes WEB_AUTH_ENDPOINT and SIGNING_KEY
// from it, gets a challenge for the partner wallet, checks it's signed by
// SIGNING_KEY, signs it, and exchanges it for a token. Then:
//   - the token opens /api/partner/me, which answers 401 without it
//   - replaying the same signed challenge is refused
//   - a challenge signed for another network is refused
//   - a challenge signed by the wrong key is refused
// Testnet only. The wallet signs a challenge; no money moves.
import { Keypair, Networks, TransactionBuilder, WebAuth } from "@stellar/stellar-sdk";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

let failures = 0;
function check(what: string, ok: boolean, detail: string) {
  if (!ok) failures += 1;
  console.log(`${ok ? "✓" : "✗"} ${what} — ${detail}`);
}

function tomlValue(toml: string, key: string): string | undefined {
  return toml.match(new RegExp(`^${key}="([^"]*)"`, "m"))?.[1];
}

async function main() {
  const base = (arg("url") ?? "http://localhost:3000").replace(/\/$/, "");
  const secret = process.env.ESCROW_FUNDER_SECRET?.trim();
  if (!secret) throw new Error("set ESCROW_FUNDER_SECRET to a partner test wallet's secret");
  const partner = Keypair.fromSecret(secret);

  const tomlRes = await fetch(`${base}/.well-known/stellar.toml`);
  const toml = await tomlRes.text();
  check("stellar.toml is served", tomlRes.ok, `${tomlRes.status} ${tomlRes.headers.get("content-type")}`);
  check("stellar.toml allows any origin", tomlRes.headers.get("access-control-allow-origin") === "*", `${tomlRes.headers.get("access-control-allow-origin")}`);
  const endpoint = tomlValue(toml, "WEB_AUTH_ENDPOINT");
  const signingKey = tomlValue(toml, "SIGNING_KEY");
  const passphrase = tomlValue(toml, "NETWORK_PASSPHRASE");
  if (!endpoint || !signingKey || !passphrase) throw new Error("stellar.toml lacks WEB_AUTH_ENDPOINT, SIGNING_KEY or NETWORK_PASSPHRASE");
  check("the network is testnet", passphrase === Networks.TESTNET, passphrase);
  console.log(`  WEB_AUTH_ENDPOINT ${endpoint}\n  SIGNING_KEY       ${signingKey}\n  partner           ${partner.publicKey()}`);

  const domain = new URL(endpoint).host;
  const challenge = async () => {
    const res = await fetch(`${endpoint}?account=${partner.publicKey()}`, { cache: "no-store" });
    if (!res.ok) throw new Error(`challenge: ${res.status} ${await res.text()}`);
    return (await res.json()) as { transaction: string; network_passphrase: string };
  };
  const post = (transaction: string) =>
    fetch(endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ transaction }) });

  // 1. The real flow.
  const c = await challenge();
  const read = WebAuth.readChallengeTx(c.transaction, signingKey, passphrase, domain, domain);
  check("the challenge is signed by SIGNING_KEY for this domain", read.clientAccountID === partner.publicKey(), `${read.matchedHomeDomain}, client ${read.clientAccountID.slice(0, 6)}…`);
  const tx = TransactionBuilder.fromXDR(c.transaction, passphrase);
  tx.sign(partner);
  const signed = tx.toXDR();
  const res = await post(signed);
  const body = (await res.json()) as { token?: string; error?: string };
  check("the signed challenge is exchanged for a token", res.ok && !!body.token, `${res.status} ${body.error ?? "token issued"}`);

  const me = await fetch(`${base}/api/partner/me`, { headers: { authorization: `Bearer ${body.token}` } });
  const meBody = (await me.json()) as { account?: string };
  check("the token opens /api/partner/me", me.ok && meBody.account === partner.publicKey(), `${me.status} ${meBody.account ?? ""}`);
  const anon = await fetch(`${base}/api/partner/me`);
  check("/api/partner/me without a session", anon.status === 401, `${anon.status}`);

  // 2. Replay.
  const replay = await post(signed);
  check("a replayed challenge is refused", replay.status === 401, `${replay.status} ${JSON.stringify(await replay.json())}`);

  // 3. Signed for another network.
  const c2 = await challenge();
  const mainnet = TransactionBuilder.fromXDR(c2.transaction, Networks.PUBLIC);
  mainnet.sign(partner);
  const wrongNet = await post(mainnet.toXDR());
  check("a challenge signed for mainnet is refused", wrongNet.status === 401, `${wrongNet.status} ${JSON.stringify(await wrongNet.json())}`);

  // 4. Wrong key.
  const c3 = await challenge();
  const forged = TransactionBuilder.fromXDR(c3.transaction, passphrase);
  forged.sign(Keypair.random());
  const wrongKey = await post(forged.toXDR());
  check("a challenge signed by another key is refused", wrongKey.status === 401, `${wrongKey.status} ${JSON.stringify(await wrongKey.json())}`);

  console.log(failures === 0 ? "ok: SEP-10 sign-in checks passed" : `${failures} check(s) failed`);
  if (failures) process.exit(1);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
