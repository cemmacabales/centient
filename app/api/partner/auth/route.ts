import { NextResponse, type NextRequest } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { checkWalletRateLimit, WALLET_BURST_LIMIT, type RateLimit } from "@/lib/rate-limit";
import { isPartnerAccount, issueChallenge, sep10Config, verifyChallenge } from "@/lib/partner/sep10";
import { clearPartnerCookie, setPartnerCookie, signPartnerToken } from "@/lib/partner/session";

export const dynamic = "force-dynamic";

/** Per IP, as on the contributor challenge: partners behind one NAT share it. */
const CHALLENGE_IP_LIMIT: RateLimit = { max: 20, windowMs: 60_000 };

/**
 * SEP-10 requires CORS on the auth endpoint so wallets and anchors on other
 * origins can sign in. Allowing any origin is safe here: a session needs the
 * partner's signature on a challenge, and the cookie this sets isn't sent
 * cross-origin (no credentials are allowed); such callers use the token.
 */
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

const NO_STORE = { "Cache-Control": "no-store", ...CORS };

function unconfigured() {
  return NextResponse.json({ error: "sep10_unconfigured" }, { status: 503, headers: NO_STORE });
}

function config() {
  try {
    return sep10Config();
  } catch (error) {
    // A signing key that is also a payout signer: refuse to sign anything.
    Sentry.captureException(error, { extra: { context: "sep10-config" } });
    return null;
  }
}

/**
 * GET /api/partner/auth?account=G… — a SEP-10 challenge (#245).
 *
 * This is stellar.toml's WEB_AUTH_ENDPOINT. The partner signs the returned
 * `transaction` with Varial, using the wallet it will fund from, and POSTs it
 * back within five minutes.
 */
export async function GET(req: NextRequest) {
  const cfg = config();
  if (!cfg) return unconfigured();

  const account = req.nextUrl.searchParams.get("account");
  if (!isPartnerAccount(account)) {
    return NextResponse.json({ error: "invalid_account" }, { status: 400, headers: NO_STORE });
  }
  const ip = req.headers.get("x-real-ip");
  if (ip && (await checkWalletRateLimit(`sep10-ip:${ip}`, CHALLENGE_IP_LIMIT))) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429, headers: NO_STORE });
  }
  if (await checkWalletRateLimit(`sep10:${account}`, WALLET_BURST_LIMIT)) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429, headers: NO_STORE });
  }
  return NextResponse.json(await issueChallenge(cfg, account), { headers: NO_STORE });
}

async function readTransaction(req: NextRequest): Promise<string | null> {
  const type = req.headers.get("content-type") ?? "";
  if (type.includes("application/x-www-form-urlencoded")) {
    const value = new URLSearchParams(await req.text()).get("transaction");
    return value || null;
  }
  const body = await req.json().catch(() => null);
  const value = body && typeof body === "object" ? (body as Record<string, unknown>).transaction : null;
  return typeof value === "string" && value ? value : null;
}

/**
 * POST /api/partner/auth — exchange a signed challenge for a session.
 *
 * Body `{ transaction }` (JSON or form-encoded, per SEP-10). Answers
 * `{ token }`, the SEP-10 JWT, and sets the same token as the partner area's
 * httpOnly cookie. A refused challenge is a 401 naming why, and leaves the
 * challenge for the real signer; see verifyChallenge.
 */
export async function POST(req: NextRequest) {
  const cfg = config();
  if (!cfg) return unconfigured();

  const transaction = await readTransaction(req);
  if (!transaction) {
    return NextResponse.json({ error: "invalid_body" }, { status: 400, headers: NO_STORE });
  }
  const ip = req.headers.get("x-real-ip");
  if (ip && (await checkWalletRateLimit(`sep10-verify-ip:${ip}`, CHALLENGE_IP_LIMIT))) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429, headers: NO_STORE });
  }
  // Per account, checked after the challenge is parsed and before any Horizon
  // lookup, so a held challenge can't be resubmitted to hammer Horizon.
  const result = await verifyChallenge(cfg, transaction, {
    allow: async (account) => !(await checkWalletRateLimit(`sep10-verify:${account}`, WALLET_BURST_LIMIT)),
  });
  if (!result.ok) {
    const status = result.reason === "rate_limited" ? 429 : 401;
    return NextResponse.json({ error: result.reason }, { status, headers: NO_STORE });
  }
  const token = await signPartnerToken({ account: result.account, nonce: result.nonce, issuer: cfg.endpoint });
  return setPartnerCookie(NextResponse.json({ token }, { headers: NO_STORE }), token);
}

/** DELETE /api/partner/auth — sign out of the partner area (same origin only). */
export async function DELETE() {
  return clearPartnerCookie(NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } }));
}

/** The CORS preflight for a cross-origin JSON POST (SEP-10). */
export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: { ...CORS, "Access-Control-Max-Age": "600" } });
}
