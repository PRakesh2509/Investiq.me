/**
 * Strict Personal-Data Exclusion & Endpoint Allowlist for Upstox Market Data API.
 *
 * Pure helper (no runtime env/timer side-effects) so it runs in Cloudflare Workers,
 * Vercel Serverless, Node SSR, and `node --test` unit verification.
 */

export class ProhibitedUpstoxEndpointError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProhibitedUpstoxEndpointError";
  }
}

export const ALLOWED_UPSTOX_HOSTS = new Set([
  "api.upstox.com",
  "api-hft.upstox.com",
  "assets.upstox.com",
]);

export const ALLOWED_UPSTOX_REST_PATHS: readonly string[] = [
  "/v2/login/authorization/dialog",
  "/v2/login/authorization/token",
  "/v3/login/auth/token/request/",
  "/v2/market-quote/quotes",
  "/v2/market-quote/ltp",
  "/v2/market-quote/ohlc",
  "/v3/market-quote/ltp",
  "/v3/market-quote/ohlc",
  "/v3/market-quote/option-greek",
  "/v2/option/contract",
  "/v2/option/chain",
  "/v2/historical-candle/",
  "/v3/historical-candle/",
  "/v2/expired-instruments/",
  "/v2/search/instruments",
  "/v3/feed/market-data-feed/authorize",
  "/market-quote/instruments/exchange/",
];

export const PROHIBITED_UPSTOX_KEYWORDS: readonly string[] = [
  "/user",
  "profile",
  "holding",
  "position",
  "margin",
  "fund",
  "balance",
  "order",
  "trade",
  "portfolio",
  "bank",
  "payment",
  "ledger",
  "charges",
  "brokerage",
  "gtt",
  "pledge",
  "mtf",
];

/**
 * Validates that `urlOrPath` targets an official Upstox Market Data / OAuth endpoint
 * and contains zero personal profile, holdings, positions, funds, margin, or order paths.
 */
export function assertAllowedUpstoxEndpoint(urlOrPath: string): string {
  const raw = String(urlOrPath ?? "").trim();
  if (!raw) {
    throw new ProhibitedUpstoxEndpointError("Empty Upstox URL rejected by allowlist.");
  }

  let pathOnly = raw;
  if (/^https?:\/\//i.test(raw)) {
    const parsed = new URL(raw);
    const host = parsed.hostname.toLowerCase();
    if (!ALLOWED_UPSTOX_HOSTS.has(host)) {
      throw new ProhibitedUpstoxEndpointError(
        `Disallowed Upstox host "${host}" rejected by market-data allowlist.`,
      );
    }
    pathOnly = parsed.pathname;
  } else {
    pathOnly = raw.split("?")[0];
  }

  const normPath = pathOnly.startsWith("/") ? pathOnly : `/${pathOnly}`;
  const lower = normPath.toLowerCase();

  for (const blocked of PROHIBITED_UPSTOX_KEYWORDS) {
    if (lower.includes(blocked)) {
      throw new ProhibitedUpstoxEndpointError(
        `Prohibited personal/trading endpoint "${normPath}" blocked by Upstox allowlist.`,
      );
    }
  }

  if (ALLOWED_UPSTOX_REST_PATHS.some((prefix) => lower.startsWith(prefix))) {
    return raw;
  }

  throw new ProhibitedUpstoxEndpointError(
    `Endpoint "${normPath}" is outside the permitted Upstox market-data allowlist.`,
  );
}
