import { stellarToml } from "@/lib/partner/stellar-toml";

export const dynamic = "force-dynamic";

/** GET /.well-known/stellar.toml — public, cross-origin readable, plain text. */
export function GET() {
  return new Response(stellarToml(), {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "public, max-age=300",
    },
  });
}

export function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
    },
  });
}
