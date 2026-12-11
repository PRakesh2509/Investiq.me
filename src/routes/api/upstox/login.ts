import { defineApiRoute } from "../../../lib/api-route.ts";
import { requireAdmin } from "../../../lib/admin-session.server.ts";
import { readEnv } from "../../../lib/api-auth.server.ts";
import {
  ensureUpstoxCredentialsLoaded,
  generateUpstoxOAuthUrl,
} from "../../../lib/upstox-token-store.server.ts";

export function resolveUpstoxRedirectUri(request: Request): string {
  const configured = readEnv("UPSTOX_REDIRECT_URI");
  if (configured) return configured;
  const url = new URL(request.url);
  const xfHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const xfProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  const origin = xfHost ? `${xfProto || "https"}://${xfHost}` : url.origin;
  return `${origin.replace(/\/+$/, "")}/api/upstox/callback`;
}

export const Route = defineApiRoute("/api/upstox/login")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const denied = await requireAdmin(request);
        if (denied) return denied;

        await ensureUpstoxCredentialsLoaded();
        const url = new URL(request.url);
        const redirectUri = resolveUpstoxRedirectUri(request);
        const state = crypto.randomUUID().replace(/-/g, "");
        const auth = generateUpstoxOAuthUrl(redirectUri, state);
        if (!auth.ok || !auth.url) {
          return Response.json(
            { ok: false, error: auth.error || "Upstox API Key is not configured." },
            { status: 400, headers: { "cache-control": "no-store" } },
          );
        }

        const isHttps = url.protocol === "https:" || redirectUri.startsWith("https://");
        const cookie = `investiq_upstox_oauth_state=${state}; HttpOnly; SameSite=Lax; Path=/; Max-Age=600${isHttps ? "; Secure" : ""}`;
        return new Response(null, {
          status: 302,
          headers: {
            Location: auth.url,
            "Set-Cookie": cookie,
            "cache-control": "no-store",
          },
        });
      },
    },
  },
});
