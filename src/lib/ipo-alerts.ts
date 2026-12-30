import type { IPO } from "./ipos.ts";

const CORP_SUFFIX_RE = /\b(ipo|limited|ltd|private|pvt)\b/gi;

/**
 * Normalizes a company name into a canonical slug so slight title variations
 * ("Alps Digital Devices Limited IPO" vs "Alps Digital Devices Ltd") collapse to one key.
 */
export function canonicalIpoCompanySlug(company: string | null | undefined): string {
  const cleaned = String(company ?? "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(CORP_SUFFIX_RE, " ")
    .replace(/\s+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned;
}

/**
 * Builds canonical deduplication identifiers for an IPO so status transitions,
 * exchange/feed source switches, or slight name edits never trigger a second alert.
 */
export function buildIpoDedupeKeys(ipo: Pick<IPO, "id" | "symbol" | "company" | "upstoxSlug">): {
  primaryId: string;
  aliasKeys: string[];
  companySlug: string;
} {
  const rawId = String(ipo.id ?? "").trim();
  const companySlug = canonicalIpoCompanySlug(ipo.company);
  const symClean = String(ipo.symbol ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "");
  const slugClean = String(ipo.upstoxSlug ?? "")
    .trim()
    .toLowerCase();

  const keys = new Set<string>();
  if (rawId) {
    keys.add(rawId);
    keys.add(`id:${rawId.toLowerCase()}`);
  }
  if (companySlug) {
    keys.add(`co:${companySlug}`);
  }
  if (
    symClean &&
    symClean.length >= 2 &&
    symClean !== "tba" &&
    symClean !== "ipo" &&
    symClean !== "na"
  ) {
    keys.add(`sym:${symClean}`);
  }
  if (slugClean) {
    keys.add(`slug:${slugClean}`);
  }

  const primaryId = rawId || (companySlug ? `co:${companySlug}` : `sym:${symClean || "unknown"}`);
  const aliasKeys = Array.from(keys);
  return { primaryId, aliasKeys, companySlug };
}

/** Days until YYYY-MM-DD in IST calendar days cleanly. */
export function daysUntilIst(dateStr: string, now = new Date()): number {
  const clean = String(dateStr ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return NaN;
  const targetUtc = Date.parse(`${clean}T00:00:00Z`);
  if (!Number.isFinite(targetUtc)) return NaN;

  const istNow = new Date(now.getTime() + 5.5 * 3600 * 1000);
  const todayIstUtc = Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate());
  return Math.round((targetUtc - todayIstUtc) / 86_400_000);
}

/**
 * Selects only currently open or upcoming-within-21-days IPOs for notifications.
 * Never falls back to historical closed, allotted, or already-listed IPOs.
 */
export function selectAlertCandidateIpos(ipos: readonly IPO[], now = new Date()): IPO[] {
  return ipos.filter((i) => {
    if (i.status === "open") return true;
    if (i.status !== "upcoming") return false;
    const dOpen = daysUntilIst(i.openDate, now);
    return Number.isFinite(dOpen) && dOpen >= 0 && dOpen <= 21;
  });
}
