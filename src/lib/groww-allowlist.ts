/**
 * Strict Personal-Data Exclusion & Endpoint Allowlist for Groww Market Data API.
 *
 * Pure helper (no runtime env/timer side-effects) so it runs in Cloudflare Workers,
 * Node SSR, and `node --test` unit verification.
 */

export class ProhibitedGrowwEndpointError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProhibitedGrowwEndpointError";
  }
}

export const ALLOWED_GROWW_HOSTS = new Set(["api.groww.in", "growwapi-assets.groww.in"]);

export const ALLOWED_GROWW_REST_PATHS: readonly string[] = [
  "/v1/token/api/access",
  "/v1/api/apex/v1/socket/token/create",
  "/v1/live-data/quote",
  "/v1/live-data/ltp",
  "/v1/live-data/ohlc",
  "/v1/live-data/greeks/",
  "/v1/option-chain/",
  "/v1/historical/candles",
  "/v1/historical/expiries",
  "/v1/historical/contracts",
  "/instruments/instrument.csv",
];

export const DEPRECATED_GROWW_PATHS: readonly string[] = ["/v1/historical/candle/range"];

export const PROHIBITED_GROWW_KEYWORDS: readonly string[] = [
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
  "smart-order",
];

/**
 * Validates that `urlOrPath` targets an official Groww Market Data endpoint
 * and contains zero personal account, portfolio, fund, profile, or order paths.
 */
export function assertAllowedGrowwEndpoint(urlOrPath: string): string {
  const raw = String(urlOrPath ?? "").trim();
  if (!raw) {
    throw new ProhibitedGrowwEndpointError("Empty Groww URL rejected by allowlist.");
  }

  let pathOnly = raw;
  if (/^https?:\/\//i.test(raw)) {
    const parsed = new URL(raw);
    const host = parsed.hostname.toLowerCase();
    if (!ALLOWED_GROWW_HOSTS.has(host)) {
      throw new ProhibitedGrowwEndpointError(
        `Disallowed Groww host "${host}" rejected by market-data allowlist.`,
      );
    }
    pathOnly = parsed.pathname;
  } else {
    pathOnly = raw.split("?")[0];
  }

  const normPath = pathOnly.startsWith("/") ? pathOnly : `/${pathOnly}`;
  const lower = normPath.toLowerCase();

  for (const dep of DEPRECATED_GROWW_PATHS) {
    if (lower.startsWith(dep)) {
      throw new ProhibitedGrowwEndpointError(
        `Deprecated Groww endpoint "${normPath}" rejected; use currently supported V2 endpoint.`,
      );
    }
  }

  for (const blocked of PROHIBITED_GROWW_KEYWORDS) {
    if (lower.includes(blocked)) {
      throw new ProhibitedGrowwEndpointError(
        `Prohibited personal/trading endpoint "${normPath}" blocked by Groww allowlist.`,
      );
    }
  }

  if (ALLOWED_GROWW_REST_PATHS.some((prefix) => lower.startsWith(prefix))) {
    return raw;
  }

  throw new ProhibitedGrowwEndpointError(
    `Endpoint "${normPath}" is outside the permitted Groww market-data allowlist.`,
  );
}
