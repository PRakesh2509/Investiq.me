import { defineApiRoute } from "../../../lib/api-route.ts";
import { constantTimeEqual } from "../../../lib/cron-auth.server.ts";
import {
  buildUpstoxVaultCookieHeader,
  exchangeUpstoxAuthCode,
} from "../../../lib/upstox-token-store.server.ts";
import { resolveUpstoxRedirectUri } from "./login.ts";

function readStateCookie(request: Request): string {
  const cookieHeader = request.headers.get("cookie") || "";
  for (const part of cookieHeader.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === "investiq_upstox_oauth_state") {
      return rest.join("=").trim();
    }
  }
  return "";
}

export const Route = defineApiRoute("/api/upstox/callback")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = new URL(request.url);
        const code = (url.searchParams.get("code") || "").trim();
        const state = (url.searchParams.get("state") || "").trim();
        const errParam = (
          url.searchParams.get("error_description") ||
          url.searchParams.get("error") ||
          ""
        ).trim();

        const adminBase = `${url.origin}/desktop/admin`;
        if (errParam) {
          return new Response(null, {
            status: 302,
            headers: {
              Location: `${adminBase}?upstox_error=${encodeURIComponent(errParam.slice(0, 180))}`,
              "cache-control": "no-store",
            },
          });
        }

        const cookieState = readStateCookie(request);
        if (!cookieState || !state || !constantTimeEqual(cookieState, state)) {
          return new Response(null, {
            status: 302,
            headers: {
              Location: `${adminBase}?upstox_error=${encodeURIComponent("Invalid or expired OAuth state. Start Upstox login from Admin Panel.")}`,
              "cache-control": "no-store",
            },
          });
        }

        if (!code) {
          return new Response(null, {
            status: 302,
            headers: {
              Location: `${adminBase}?upstox_error=${encodeURIComponent("Upstox callback did not include an authorization code.")}`,
              "cache-control": "no-store",
            },
          });
        }

        const redirectUri = resolveUpstoxRedirectUri(request);
        const res = await exchangeUpstoxAuthCode(code, redirectUri);
        const target = res.ok
          ? `${adminBase}?upstox=connected`
          : `${adminBase}?upstox_error=${encodeURIComponent(res.message.slice(0, 180))}`;

        const headers = new Headers({
          Location: target,
          "cache-control": "no-store",
        });
        headers.append(
          "Set-Cookie",
          "investiq_upstox_oauth_state=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0",
        );
        if (res.ok) {
          const vaultCookie = await buildUpstoxVaultCookieHeader({ request });
          if (vaultCookie) headers.append("Set-Cookie", vaultCookie);
        }

        return new Response(null, {
          status: 302,
          headers,
        });
      },
    },
  },
});
