import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { Keypair } from "@stellar/stellar-sdk";
import { signPartnerToken } from "@/lib/partner/session";
import { signLabelerJWT } from "@/lib/labeler-auth";

// SOW metric: 0 partner routes answer without a SEP-10 session (#245). This
// finds every route under app/api/partner, so a route #251 or later adds is
// held to it without anyone remembering to list it. Only the sign-in endpoint
// itself (auth/) is public.

const ROOT = path.resolve(__dirname, "..");
const PUBLIC = new Set(["auth/route.ts"]);
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

function routeFiles(dir: string, base = ""): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name === "__tests__") return [];
    const full = path.join(dir, name);
    const rel = base ? `${base}/${name}` : name;
    if (statSync(full).isDirectory()) return routeFiles(full, rel);
    return name === "route.ts" ? [rel] : [];
  });
}

/** Dynamic segments ([id]) get a placeholder value. */
function urlFor(rel: string): string {
  const segments = path.dirname(rel).split("/").map((s) => (s.startsWith("[") ? "00000000-0000-4000-8000-000000000000" : s));
  return `http://localhost/api/partner/${segments.join("/")}`;
}

function paramsFor(rel: string) {
  const params: Record<string, string> = {};
  for (const s of path.dirname(rel).split("/")) {
    const m = s.match(/^\[(?:\.\.\.)?(.+)\]$/);
    if (m) params[m[1]] = "00000000-0000-4000-8000-000000000000";
  }
  return { params: Promise.resolve(params) };
}

const routes = routeFiles(ROOT).filter((rel) => !PUBLIC.has(rel));

describe("every partner route needs a SEP-10 session", () => {
  it("finds the partner routes", () => {
    expect(routes).toContain("me/route.ts");
  });

  for (const rel of routes) {
    it(`${rel} answers 401 without one, and to a contributor session`, async () => {
      const mod = (await import(path.join(ROOT, rel))) as Record<string, unknown>;
      const handlers = METHODS.filter((m) => typeof mod[m] === "function");
      expect(handlers.length).toBeGreaterThan(0);

      const contributor = await signLabelerJWT("user-1");
      const forged = await signPartnerToken({ account: Keypair.random().publicKey(), nonce: "n", issuer: "x" });
      for (const method of handlers) {
        const handler = mod[method] as (req: NextRequest, ctx: unknown) => Promise<Response>;
        const cases: Array<[string, Record<string, string>]> = [
          ["no session", {}],
          ["a contributor session cookie", { cookie: `labeler_session=${contributor}` }],
          ["a contributor JWT as bearer", { authorization: `Bearer ${contributor}` }],
          ["a tampered partner token", { authorization: `Bearer ${forged.slice(0, -2)}xx` }],
        ];
        for (const [what, headers] of cases) {
          const req = new NextRequest(urlFor(rel), { method, headers });
          const res = await handler(req, paramsFor(rel));
          expect(res.status, `${method} ${rel} with ${what}`).toBe(401);
        }
      }
    });
  }
});

describe("GET /api/partner/me", () => {
  it("answers with a partner session, from the bearer token or the cookie", async () => {
    const { GET } = await import("@/app/api/partner/me/route");
    const account = Keypair.random().publicKey();
    const token = await signPartnerToken({ account, nonce: "abc", issuer: "https://centient.work/api/partner/auth" });
    for (const headers of [{ authorization: `Bearer ${token}` }, { cookie: `partner_session=${token}` }] as Record<string, string>[]) {
      const res = await GET(new NextRequest("http://localhost/api/partner/me", { headers }), undefined);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ account });
    }
  });
});
