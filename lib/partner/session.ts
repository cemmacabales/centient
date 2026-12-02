// Partner sessions (#245): what a verified SEP-10 challenge turns into.
//
// The session is a SEP-10 JWT: `sub` is the partner's G… account, `jti` the
// challenge it came from, `iss` the WEB_AUTH_ENDPOINT. It's returned as
// `{ token }` (the SEP-10 response, for API clients sending
// `Authorization: Bearer`) and set as an httpOnly cookie for the partner area.
//
// It's signed with a key derived from the app's JWT secret under its own label
// and checked against its own audience, so a partner token is never a
// contributor or admin session and neither of those is a partner session.
import { createHash } from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import { NextResponse, type NextRequest } from "next/server";
import { isPartnerAccount } from "./sep10";

export const PARTNER_COOKIE = "partner_session";
export const PARTNER_AUDIENCE = "centient-partner";
export const PARTNER_SESSION_SECONDS = 24 * 60 * 60;

function key(): Uint8Array {
  const secret =
    process.env.PARTNER_JWT_SECRET ?? process.env.LABELER_JWT_SECRET ?? process.env.ADMIN_JWT_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("PARTNER_JWT_SECRET (or LABELER_JWT_SECRET) must be set and at least 32 characters long");
  }
  return createHash("sha256").update(`centient partner session v1\0${secret}`).digest();
}

export async function signPartnerToken(input: { account: string; nonce: string; issuer: string }): Promise<string> {
  return new SignJWT({})
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(input.account)
    .setIssuer(input.issuer)
    .setAudience(PARTNER_AUDIENCE)
    .setJti(createHash("sha256").update(input.nonce).digest("hex"))
    .setIssuedAt()
    .setExpirationTime(`${PARTNER_SESSION_SECONDS}s`)
    .sign(key());
}

export interface PartnerSession {
  account: string;
  expiresAt: Date;
}

export async function verifyPartnerToken(token: string): Promise<PartnerSession | null> {
  try {
    const { payload } = await jwtVerify(token, key(), { audience: PARTNER_AUDIENCE, algorithms: ["HS256"] });
    if (!isPartnerAccount(payload.sub) || !payload.exp) return null;
    return { account: payload.sub, expiresAt: new Date(payload.exp * 1000) };
  } catch {
    return null;
  }
}

/** The partner behind this request: a Bearer token, else the session cookie. */
export async function getPartnerSession(req: NextRequest): Promise<PartnerSession | null> {
  const header = req.headers.get("authorization");
  const bearer = header?.match(/^Bearer\s+(\S+)$/i)?.[1];
  const token = bearer ?? req.cookies.get(PARTNER_COOKIE)?.value;
  return token ? verifyPartnerToken(token) : null;
}

export function setPartnerCookie(res: NextResponse, token: string): NextResponse {
  res.cookies.set(PARTNER_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: PARTNER_SESSION_SECONDS,
  });
  return res;
}

export function clearPartnerCookie(res: NextResponse): NextResponse {
  res.cookies.set(PARTNER_COOKIE, "", { httpOnly: true, path: "/", maxAge: 0 });
  return res;
}

export function partnerUnauthorized(): NextResponse {
  return NextResponse.json(
    { error: "sep10_session_required" },
    { status: 401, headers: { "WWW-Authenticate": 'Bearer realm="centient-partner"' } },
  );
}

type PartnerHandler<C> = (req: NextRequest, context: C, partner: PartnerSession) => Promise<Response> | Response;

/**
 * Wrap a partner route: no SEP-10 session, no answer (401). Every route under
 * app/api/partner except the sign-in endpoint itself is wrapped, and
 * app/api/partner/__tests__/every-route-needs-sep10.test.ts holds them to it.
 */
export function withPartner<C = unknown>(handler: PartnerHandler<C>) {
  return async (req: NextRequest, context: C): Promise<Response> => {
    const partner = await getPartnerSession(req);
    if (!partner) return partnerUnauthorized();
    return handler(req, context, partner);
  };
}
