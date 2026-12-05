import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Keypair } from "@stellar/stellar-sdk";
import { stellarToml } from "@/lib/partner/stellar-toml";
import { GET, OPTIONS } from "@/app/.well-known/stellar.toml/route";
import { assertPartnerKeysNotPayoutSigners } from "@/lib/stellar/key-custody";

const SEP10 = Keypair.random();
const SEP7 = Keypair.random();
const PAYOUT = Keypair.random().publicKey();
const RESERVE = Keypair.random().publicKey();
const saved = { ...process.env };

beforeEach(() => {
  process.env.STELLAR_NETWORK = "testnet";
});
afterEach(() => {
  process.env = { ...saved };
});

const env = {
  SEP10_SIGNING_SECRET: SEP10.secret(),
  SEP7_SIGNING_SECRET: SEP7.secret(),
  NEXT_PUBLIC_APP_URL: "https://centient.work",
  STELLAR_PLATFORM_ACCOUNT: PAYOUT,
  STELLAR_COLD_RESERVE_ACCOUNT: RESERVE,
} as unknown as NodeJS.ProcessEnv;

describe("stellar.toml", () => {
  it("publishes the SEP-10 endpoint and keys, the network and the accounts", () => {
    const toml = stellarToml(env);
    expect(toml).toContain('NETWORK_PASSPHRASE="Test SDF Network ; September 2015"');
    expect(toml).toContain('WEB_AUTH_ENDPOINT="https://centient.work/api/partner/auth"');
    expect(toml).toContain(`SIGNING_KEY="${SEP10.publicKey()}"`);
    expect(toml).toContain(`URI_REQUEST_SIGNING_KEY="${SEP7.publicKey()}"`);
    expect(toml).toContain(`ACCOUNTS=["${PAYOUT}", "${RESERVE}"]`);
    expect(toml).toContain('ORG_URL="https://centient.work"');
  });

  it("never publishes a secret", () => {
    const toml = stellarToml(env);
    expect(toml).not.toContain(SEP10.secret());
    expect(toml).not.toContain(SEP7.secret());
    expect(toml).not.toMatch(/"S[A-Z2-7]{55}"/);
  });

  it("leaves out SEP-10 when it's off, or its key is a payout signer", () => {
    expect(stellarToml({ ...env, SEP10_SIGNING_SECRET: undefined })).not.toContain("WEB_AUTH_ENDPOINT");
    expect(stellarToml({ ...env, STELLAR_OPS_SIGNER_PUBLIC: SEP10.publicKey() })).not.toContain("SIGNING_KEY");
  });

  it("is served as plain text, readable from any origin", async () => {
    Object.assign(process.env, env);
    const res = GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(await res.text()).toContain("SIGNING_KEY=");
    expect(OPTIONS().headers.get("access-control-allow-origin")).toBe("*");
  });
});

describe("assertPartnerKeysNotPayoutSigners", () => {
  const ops = Keypair.random();
  it("passes separate keys", () => {
    expect(() => assertPartnerKeysNotPayoutSigners({ ...env, STELLAR_OPS_SIGNER_SECRET: ops.secret() })).not.toThrow();
  });

  it.each([
    ["the payout account (master)", { STELLAR_PLATFORM_ACCOUNT: SEP10.publicKey() }],
    ["the ops signer (public)", { STELLAR_OPS_SIGNER_PUBLIC: SEP10.publicKey() }],
    ["the ops signer (seed held)", { STELLAR_OPS_SIGNER_SECRET: SEP10.secret() }],
    ["the policy co-signer", { STELLAR_POLICY_SIGNER_PUBLIC: SEP10.publicKey() }],
    ["the cold reserve", { STELLAR_COLD_RESERVE_ACCOUNT: SEP10.publicKey() }],
    ["a cold reserve signer", { STELLAR_COLD_POLICY_SIGNER_PUBLIC: SEP10.publicKey() }],
  ])("refuses a SEP-10 key that is %s", (_what, extra) => {
    expect(() => assertPartnerKeysNotPayoutSigners({ ...env, ...extra })).toThrow(/SEP10_SIGNING_SECRET/);
  });

  it("refuses a SEP-7 key that is a payout signer", () => {
    expect(() => assertPartnerKeysNotPayoutSigners({ ...env, STELLAR_POLICY_SIGNER_PUBLIC: SEP7.publicKey() })).toThrow(
      /SEP7_SIGNING_SECRET/,
    );
  });
});
