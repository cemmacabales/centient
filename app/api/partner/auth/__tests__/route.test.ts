import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { Keypair, Networks, TransactionBuilder } from "@stellar/stellar-sdk";
import { truncateAll } from "@/tests/helpers/db";

// The partner's account isn't on-chain in these tests: its own key signs.
vi.mock("@/lib/partner/sep10", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/partner/sep10")>();
  return {
    ...real,
    verifyChallenge: (cfg: Parameters<typeof real.verifyChallenge>[0], tx: string) =>
      real.verifyChallenge(cfg, tx, { loadSigners: async () => null }),
  };
});

import { DELETE, GET, OPTIONS, POST } from "@/app/api/partner/auth/route";
import { GET as ME } from "@/app/api/partner/me/route";

const SERVER = Keypair.random();
const saved = { ...process.env };

beforeEach(async () => {
  process.env.STELLAR_NETWORK = "testnet";
  process.env.SEP10_SIGNING_SECRET = SERVER.secret();
  process.env.NEXT_PUBLIC_APP_URL = "https://centient.work";
  await truncateAll();
});

afterEach(() => {
  process.env = { ...saved };
});

const challenge = (account: string) =>
  GET(new NextRequest(`http://localhost/api/partner/auth?account=${account}`));

describe("/api/partner/auth", () => {
  it("challenge → Varial-style signature → session that opens /api/partner/me", async () => {
    const partner = Keypair.random();
    const res = await challenge(partner.publicKey());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.network_passphrase).toBe(Networks.TESTNET);

    const tx = TransactionBuilder.fromXDR(body.transaction, Networks.TESTNET);
    tx.sign(partner);
    const signedIn = await POST(
      new NextRequest("http://localhost/api/partner/auth", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ transaction: tx.toXDR() }),
      }),
    );
    expect(signedIn.status).toBe(200);
    const { token } = await signedIn.json();
    expect(signedIn.headers.get("set-cookie")).toMatch(/partner_session=.+HttpOnly/i);

    const me = await ME(new NextRequest("http://localhost/api/partner/me", { headers: { authorization: `Bearer ${token}` } }), undefined);
    expect(await me.json()).toMatchObject({ account: partner.publicKey() });

    // Replay: the same signed challenge gets no second session.
    const replay = await POST(
      new NextRequest("http://localhost/api/partner/auth", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ transaction: tx.toXDR() }).toString(),
      }),
    );
    expect(replay.status).toBe(401);
    expect(await replay.json()).toEqual({ error: "challenge_not_found" });
  });

  it("refuses a bad account and a missing transaction", async () => {
    expect((await challenge("not-an-account")).status).toBe(400);
    expect((await challenge(`M${"A".repeat(68)}`)).status).toBe(400);
    const empty = await POST(new NextRequest("http://localhost/api/partner/auth", { method: "POST", body: "{}" }));
    expect(empty.status).toBe(400);
  });

  it("answers 503 when SEP-10 isn't configured, or its key is a payout signer", async () => {
    delete process.env.SEP10_SIGNING_SECRET;
    expect((await challenge(Keypair.random().publicKey())).status).toBe(503);
    process.env.SEP10_SIGNING_SECRET = SERVER.secret();
    process.env.STELLAR_POLICY_SIGNER_PUBLIC = SERVER.publicKey();
    expect((await challenge(Keypair.random().publicKey())).status).toBe(503);
  });

  it("answers cross-origin, as SEP-10 requires: CORS on every answer and a preflight", async () => {
    const partner = Keypair.random();
    const res = await challenge(partner.publicKey());
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    const refused = await POST(new NextRequest("http://localhost/api/partner/auth", { method: "POST", body: "{}" }));
    expect(refused.headers.get("access-control-allow-origin")).toBe("*");
    const preflight = OPTIONS();
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-methods")).toContain("POST");
    expect(preflight.headers.get("access-control-allow-headers")).toContain("Content-Type");
    expect(preflight.headers.get("access-control-allow-credentials")).toBeNull();
  });

  it("DELETE clears the session cookie", async () => {
    const res = await DELETE();
    expect(res.headers.get("set-cookie")).toMatch(/partner_session=;.*Max-Age=0/i);
  });
});
