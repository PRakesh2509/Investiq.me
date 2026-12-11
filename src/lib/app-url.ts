/**
 * Single source of truth for the public production base URL (`https://www.investiqq.me`).
 *
 * Server: PROD_URL / VERCEL_PROJECT_PRODUCTION_URL. Browser: window.location.origin or VITE_PROD_URL.
 * Falls back to https://www.investiqq.me so links, webhooks, OAuth redirects, and curl examples stay consistent.
 */

export const DEFAULT_PROD_URL = "https://www.investiqq.me";

function clean(url: string | undefined | null): string {
  return (url ?? "").trim().replace(/\/+$/, "");
}

export function getAppBaseUrl(): string {
  const serverEnv =
    typeof process !== "undefined" && process.env ? clean(process.env.PROD_URL) : "";
  if (serverEnv) return serverEnv;

  const vercelProd =
    typeof process !== "undefined" && process.env
      ? clean(process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL)
      : "";
  if (vercelProd) {
    return vercelProd.startsWith("http") ? vercelProd : `https://${vercelProd}`;
  }

  const viteEnv = clean(import.meta.env?.VITE_PROD_URL as string | undefined);
  if (viteEnv) return viteEnv;

  return DEFAULT_PROD_URL;
}

export function appUrl(path = ""): string {
  const suffix = path ? (path.startsWith("/") ? path : `/${path}`) : "";
  if (typeof window !== "undefined" && window.location?.origin) {
    return `${clean(window.location.origin)}${suffix}`;
  }
  return `${getAppBaseUrl()}${suffix}`;
}
