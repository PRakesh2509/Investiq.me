import { calculateListingScenarios, computeIpoScore } from "./ipos/scoring.ts";
import type {
  IPO,
  IpoCategory,
  IpoFinancials,
  IpoPeerComparison,
  IpoStatus,
} from "./ipos/types.ts";

export const UPSTOX_IPO_HOME_URL = "https://upstox.com/ipo/";

export interface UpstoxIpoTimeline {
  preApplyStartDate?: string;
  applicationStartDate?: string;
  applicationEndDate?: string;
  allotmentStartDate?: string;
  refundInitiationDate?: string;
  allotmentDate?: string;
  listingDate?: string;
  mandateEndDate?: string;
}

export interface UpstoxRawIpoRecord {
  ipoRefId: string;
  slug?: string;
  symbol?: string;
  status?: string;
  name?: string;
  isin?: string;
  faceValue?: number;
  issueSize?: number;
  issueType?: string;
  lotSize?: number;
  minimumQuantity?: number;
  cutOffPrice?: number;
  minimumPrice?: number;
  maximumPrice?: number;
  listingPrice?: number;
  listingGain?: number;
  biddingStartDate?: string;
  biddingEndDate?: string;
  dailyStartTime?: string;
  dailyEndTime?: string;
  industry?: string;
  listingExchange?: string;
  rhpUrl?: string;
  allotmentLinkUrl?: string;
  nseEnabled?: boolean;
  bseEnabled?: boolean;
  totalSubscription?: string | number;
  timeline?: UpstoxIpoTimeline;
  mediaInfo?: {
    ipoName?: string;
    logoUrl?: string;
  };
}

export interface UpstoxSubscriptionRow {
  subscriptionType?: string;
  qtyApplied?: string | number;
  qtyReserved?: string | number;
  subscriptionValue?: string | number;
}

export interface UpstoxIpoDetail {
  slug: string;
  aboutSummary?: string;
  registrar?: string;
  allotmentUrl?: string;
  subscription: {
    qib: number | null;
    nii: number | null;
    retail: number | null;
    total: number | null;
  };
  financials: IpoFinancials[];
  peers: IpoPeerComparison[];
  postIssuePe: number | null;
  strengths: string[];
  risks: string[];
  useOfProceeds: string[];
  freshIssueText?: string;
  ofsText?: string;
}

export interface UpstoxIpoFeedResult {
  fetchedAt: string;
  sourceUrl: string;
  records: UpstoxRawIpoRecord[];
}

const REQUEST_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "en-IN,en;q=0.9",
};

/** Decode Next.js App Router RSC flight text blocks from HTML without regex catastrophic backtracking. */
export function extractNextFlightText(html: string): string {
  const marker = 'self.__next_f.push([1,"';
  const chunks: string[] = [];
  let pos = 0;

  while (pos < html.length) {
    const idx = html.indexOf(marker, pos);
    if (idx === -1) break;
    let i = idx + marker.length;
    let escaped = false;
    while (i < html.length) {
      const ch = html[i];
      if (escaped) {
        escaped = false;
        i++;
        continue;
      }
      if (ch === "\\") {
        escaped = true;
        i++;
        continue;
      }
      if (ch === '"') break;
      i++;
    }
    const rawQuoted = html.slice(idx + marker.length - 1, i + 1);
    try {
      const decoded = JSON.parse(rawQuoted);
      if (typeof decoded === "string") chunks.push(decoded);
    } catch {
      // Ignore malformed chunk and continue scanning remaining RSC payloads
    }
    pos = i + 1;
  }

  return chunks.join("\n");
}

/** Parse `<hexId>:<json>` reference rows from an extracted RSC Flight stream. */
export function extractNextFlightRefs(flightText: string): Record<string, unknown> {
  const refs: Record<string, unknown> = {};
  for (const line of flightText.split("\n")) {
    const colon = line.indexOf(":");
    if (colon <= 0 || colon > 8) continue;
    const key = line.slice(0, colon);
    if (!/^[0-9a-f]+$/i.test(key)) continue;
    const rest = line.slice(colon + 1);
    if (!rest.startsWith("{") && !rest.startsWith("[")) continue;
    try {
      refs[`$${key}`] = JSON.parse(rest);
    } catch {
      // Skip non-JSON flight chunks
    }
  }
  return refs;
}

/** Resolve recursive `$hex` RSC pointers safely with cycle/depth guards. */
export function resolveFlightValue(
  value: unknown,
  refs: Record<string, unknown>,
  depth = 0,
): unknown {
  if (depth > 8 || value == null) return value;
  if (typeof value === "string" && value.startsWith("$") && refs[value] !== undefined) {
    return resolveFlightValue(refs[value], refs, depth + 1);
  }
  if (Array.isArray(value)) {
    return value.map((item) => resolveFlightValue(item, refs, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = resolveFlightValue(v, refs, depth + 1);
    }
    return out;
  }
  return value;
}

function readBalancedJsonObject(
  text: string,
  braceStart: number,
): { end: number; obj: Record<string, unknown> | null } {
  let depth = 0;
  let inStr = false;
  let escaped = false;
  let end = braceStart;

  for (; end < text.length; end++) {
    const ch = text[end];
    if (inStr) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inStr = false;
      }
      continue;
    }
    if (ch === '"') {
      inStr = true;
    } else if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) break;
    }
  }

  if (depth !== 0) return { end: braceStart + 1, obj: null };
  try {
    const parsed = JSON.parse(text.slice(braceStart, end + 1));
    return {
      end: end + 1,
      obj:
        parsed && typeof parsed === "object" && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : null,
    };
  } catch {
    return { end: end + 1, obj: null };
  }
}

/** Parse all live IPO records embedded in `https://upstox.com/ipo/` HTML. */
export function parseUpstoxIpoListHtml(
  html: string,
  fetchedAt = new Date().toISOString(),
): UpstoxIpoFeedResult {
  const flightText = extractNextFlightText(html);
  const refs = extractNextFlightRefs(flightText);
  const seen = new Map<string, UpstoxRawIpoRecord>();

  let pos = 0;
  while (pos < flightText.length) {
    const markerIdx = flightText.indexOf('"ipoRefId":', pos);
    if (markerIdx === -1) break;

    let braceStart = markerIdx;
    while (braceStart > 0 && flightText[braceStart] !== "{") braceStart--;

    const { end, obj } = readBalancedJsonObject(flightText, braceStart);
    pos = Math.max(markerIdx + 12, end);
    if (
      !obj ||
      typeof obj.ipoRefId !== "string" ||
      typeof obj.status !== "string" ||
      typeof obj.name !== "string"
    ) {
      continue;
    }

    const resolved = resolveFlightValue(obj, refs) as UpstoxRawIpoRecord;
    const key = resolved.ipoRefId;
    const prev = seen.get(key);
    if (!prev || (resolved.timeline && !prev.timeline)) {
      seen.set(key, resolved);
    }
  }

  return {
    fetchedAt,
    sourceUrl: UPSTOX_IPO_HOME_URL,
    records: Array.from(seen.values()),
  };
}

function toFiniteNumber(val: unknown): number | null {
  if (val == null || val === "") return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function extractIsoDate(val: unknown): string {
  const str = String(val ?? "").trim();
  const match = str.match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : "";
}

function stripHtmlOrMarkdown(val: unknown): string {
  if (typeof val !== "string") return "";
  return val
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function flattenTextFromRichNode(node: unknown): string {
  if (typeof node === "string") return node;
  if (Array.isArray(node)) {
    return node.map(flattenTextFromRichNode).filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
  }
  if (node && typeof node === "object") {
    return Object.values(node as Record<string, unknown>)
      .map(flattenTextFromRichNode)
      .filter(Boolean)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
  }
  return "";
}

function extractDehydratedQueries(refs: Record<string, unknown>): {
  contentDetails: Record<string, any> | null;
  nextGenDetails: Record<string, any> | null;
  subscriptionPayload: unknown;
} {
  let contentDetails: Record<string, any> | null = null;
  let nextGenDetails: Record<string, any> | null = null;
  let subscriptionPayload: unknown = null;

  const walk = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    const obj = node as Record<string, unknown>;
    const queries = (obj.state as Record<string, unknown> | undefined)?.queries ?? obj.queries;
    if (Array.isArray(queries)) {
      for (const q of queries) {
        if (!q || typeof q !== "object") continue;
        const keyArr = (q as Record<string, unknown>).queryKey;
        const queryKey = Array.isArray(keyArr) ? String(keyArr[0] ?? "") : "";
        const data = (q as { state?: { data?: unknown } })?.state?.data;
        if (!data || typeof data !== "object") continue;
        if (queryKey === "ipo-content-details") {
          contentDetails = data as Record<string, any>;
        } else if (queryKey === "ipo-next-gen-details") {
          nextGenDetails = data as Record<string, any>;
        } else if (queryKey === "ipo-subscription-by-slug") {
          subscriptionPayload = data;
        }
      }
    }
  };

  for (const val of Object.values(refs)) {
    walk(resolveFlightValue(val, refs));
  }
  return { contentDetails, nextGenDetails, subscriptionPayload };
}

/** Parse live Upstox IPO detail page (`https://upstox.com/ipo/<slug>/`) for category subscription & fundamentals. */
export function parseUpstoxIpoDetailHtml(html: string, slug = ""): UpstoxIpoDetail | null {
  const flightText = extractNextFlightText(html);
  if (!flightText) return null;
  const refs = extractNextFlightRefs(flightText);

  const { contentDetails, nextGenDetails, subscriptionPayload } = extractDehydratedQueries(refs);

  if (!contentDetails && !nextGenDetails && !subscriptionPayload) {
    return null;
  }

  // Extract latest subscription rows from `subscriptionPayload` or `nextGenDetails.dailySubscriptionInfos`
  const rows: UpstoxSubscriptionRow[] = [];
  if (Array.isArray(subscriptionPayload) && subscriptionPayload.length > 0) {
    const latest = subscriptionPayload[0] as { subscription?: UpstoxSubscriptionRow[] };
    if (Array.isArray(latest?.subscription)) {
      rows.push(...latest.subscription);
    }
  } else if (
    Array.isArray(nextGenDetails?.dailySubscriptionInfos) &&
    nextGenDetails.dailySubscriptionInfos.length > 0
  ) {
    const days = nextGenDetails.dailySubscriptionInfos as Array<{
      subscription?: UpstoxSubscriptionRow[];
    }>;
    const lastDay = days[days.length - 1];
    if (Array.isArray(lastDay?.subscription)) rows.push(...lastDay.subscription);
  }

  let qib: number | null = null;
  let nii: number | null = null;
  let retail: number | null = null;
  let total: number | null = null;

  for (const row of rows) {
    const kind = String(row.subscriptionType ?? "").toUpperCase();
    const val = toFiniteNumber(row.subscriptionValue);
    if (val === null) continue;
    if (kind.includes("QIB")) qib = val;
    else if (kind.includes("NII") || kind.includes("HNI")) nii = val;
    else if (kind.includes("RETAIL") || kind === "IND" || kind === "RII") retail = val;
    else if (kind === "TOTAL") total = val;
  }

  if (total === null && nextGenDetails) {
    total = toFiniteNumber(nextGenDetails.totalSubscription);
  }

  // Extract 3-year financials from `contentDetails.performance`
  const financials: IpoFinancials[] = [];
  const perf = contentDetails?.performance as
    | {
        revenue?: Array<{ year?: string; value?: number }>;
        pat?: Array<{ year?: string; value?: number }>;
        ebitda?: Array<{ year?: string; value?: number }>;
      }
    | undefined;
  const kpis = contentDetails?.kpis as
    | {
        roe?: number | null;
        ebitdaMargin?: number | null;
        debtToEquityRatio?: number | null;
      }
    | undefined;

  if (Array.isArray(perf?.revenue) && perf.revenue.length > 0) {
    const byYear = new Map<string, IpoFinancials>();
    for (const r of perf.revenue) {
      const fy = String(r.year ?? "").trim();
      const rev = toFiniteNumber(r.value);
      if (!fy || rev === null) continue;
      byYear.set(fy, { fy, revenueCr: +rev.toFixed(2), patCr: 0 });
    }
    if (Array.isArray(perf.pat)) {
      for (const p of perf.pat) {
        const fy = String(p.year ?? "").trim();
        const patVal = toFiniteNumber(p.value);
        if (!fy || patVal === null) continue;
        const existing = byYear.get(fy);
        if (existing) existing.patCr = +patVal.toFixed(2);
      }
    }
    if (Array.isArray(perf.ebitda)) {
      for (const e of perf.ebitda) {
        const fy = String(e.year ?? "").trim();
        const ebVal = toFiniteNumber(e.value);
        const existing = byYear.get(fy);
        if (existing && ebVal !== null && existing.revenueCr > 0) {
          existing.ebitdaMarginPct = +((ebVal / existing.revenueCr) * 100).toFixed(1);
        }
      }
    }
    const ordered = Array.from(byYear.values());
    if (ordered.length > 0 && kpis) {
      const last = ordered[ordered.length - 1];
      if (toFiniteNumber(kpis.roe) !== null) last.roePct = toFiniteNumber(kpis.roe) ?? undefined;
      if (toFiniteNumber(kpis.debtToEquityRatio) !== null) {
        last.debtToEquity = toFiniteNumber(kpis.debtToEquityRatio) ?? undefined;
      }
      if (last.ebitdaMarginPct === undefined && toFiniteNumber(kpis.ebitdaMargin) !== null) {
        last.ebitdaMarginPct = toFiniteNumber(kpis.ebitdaMargin) ?? undefined;
      }
    }
    financials.push(...ordered);
  }

  // Extract peers & PE ratio
  const peers: IpoPeerComparison[] = [];
  const comp = contentDetails?.comparison as
    | {
        peRatio?: {
          thisIpo?: { value?: number | null };
          companiesList?: Array<{ companyName?: string; value?: number | null }>;
        };
      }
    | undefined;
  const postIssuePe = toFiniteNumber(comp?.peRatio?.thisIpo?.value);
  if (Array.isArray(comp?.peRatio?.companiesList)) {
    for (const c of comp.peRatio.companiesList.slice(0, 4)) {
      const peerPe = toFiniteNumber(c?.value);
      if (!c?.companyName || peerPe === null) continue;
      peers.push({
        name: String(c.companyName).trim(),
        pe: peerPe,
        revenueCr: 0,
        patCr: 0,
      });
    }
  }

  const strengths = Array.isArray(contentDetails?.strength)
    ? (contentDetails.strength as Array<{ title?: string; description?: string }>)
        .slice(0, 4)
        .map((s) => {
          const title = stripHtmlOrMarkdown(s.title);
          const desc = stripHtmlOrMarkdown(s.description);
          return desc ? `${title}: ${desc}` : title;
        })
        .filter(Boolean)
    : [];

  const risks = Array.isArray(contentDetails?.weakness)
    ? (contentDetails.weakness as Array<{ title?: string; description?: string }>)
        .slice(0, 4)
        .map((w) => {
          const title = stripHtmlOrMarkdown(w.title);
          const desc = stripHtmlOrMarkdown(w.description);
          return desc ? `${title}: ${desc}` : title;
        })
        .filter(Boolean)
    : [];

  const useOfProceeds = Array.isArray(contentDetails?.objectives)
    ? (contentDetails.objectives as Array<{ title?: string; description?: string; ratio?: number }>)
        .slice(0, 4)
        .map((o) => {
          const title = stripHtmlOrMarkdown(o.title);
          const pct = toFiniteNumber(o.ratio);
          const desc = stripHtmlOrMarkdown(o.description);
          return `${title}${pct !== null ? ` (${pct}%)` : ""}${desc ? ` — ${desc}` : ""}`;
        })
        .filter(Boolean)
    : [];

  const regInfo = nextGenDetails?.registrarInfo as { name?: string; website?: string } | undefined;
  const regLead = contentDetails?.leadManagersAndRegistrar as
    | { registrarToTheIssue?: string }
    | undefined;
  const registrar = String(regInfo?.name || regLead?.registrarToTheIssue || "").trim() || undefined;
  const allotmentUrl =
    String(nextGenDetails?.allotmentLinkUrl || regInfo?.website || "").trim() || undefined;

  const overviewText = flattenTextFromRichNode(contentDetails?.overview);
  const aboutText = flattenTextFromRichNode(contentDetails?.about);

  const freshMatch = overviewText.match(/fresh issue of\s+₹?([\d,.]+\s*(?:crore|cr)?)/i);
  const ofsMatch = overviewText.match(/offer for sale of\s+₹?([\d,.]+\s*(?:crore|cr)?)/i);

  return {
    slug,
    aboutSummary: aboutText ? aboutText.slice(0, 450) : undefined,
    registrar,
    allotmentUrl,
    subscription: { qib, nii, retail, total },
    financials,
    peers,
    postIssuePe,
    strengths,
    risks,
    useOfProceeds,
    freshIssueText: freshMatch ? `₹${freshMatch[1]}` : undefined,
    ofsText: ofsMatch ? `₹${ofsMatch[1]}` : undefined,
  };
}

export function inferRegistrarName(allotmentUrl?: string, explicitRegistrar?: string): string {
  if (explicitRegistrar && explicitRegistrar.trim()) return explicitRegistrar.trim();
  const u = (allotmentUrl ?? "").toLowerCase();
  if (u.includes("mufg") || u.includes("linkintime")) return "MUFG Intime India (Link Intime)";
  if (u.includes("kfintech")) return "KFin Technologies Ltd";
  if (u.includes("bigshare")) return "Bigshare Services Pvt Ltd";
  if (u.includes("cameo")) return "Cameo Corporate Services Ltd";
  if (u.includes("purva")) return "Purva Sharegistry (India) Pvt Ltd";
  if (u.includes("maashitla")) return "Maashitla Securities Pvt Ltd";
  if (u.includes("skyline")) return "Skyline Financial Services";
  return "Official IPO Registrar";
}

function resolveExchange(raw: UpstoxRawIpoRecord, category: IpoCategory): IPO["exchange"] {
  const ex = String(raw.listingExchange ?? "").toUpperCase();
  const hasNse = raw.nseEnabled || ex.includes("NSE");
  const hasBse = raw.bseEnabled || ex.includes("BSE");
  if (hasNse && hasBse) return "NSE & BSE";
  if (category === "SME") return hasNse ? "NSE Emerge" : "BSE SME";
  return hasBse && !hasNse ? "BSE" : "NSE";
}

function resolveUpstoxRecordStatus(raw: UpstoxRawIpoRecord, todayIso: string): IpoStatus {
  const s = String(raw.status ?? "")
    .toLowerCase()
    .trim();
  if (s === "open") return "open";
  if (s === "listed") return "listed";
  if (s === "closed" || s === "allotted") {
    const allot = extractIsoDate(raw.timeline?.allotmentDate);
    if (allot && todayIso >= allot) return "allotted";
    return "closed";
  }
  return "upcoming";
}

function buildScoreFromLiveMetrics(params: {
  totalSub: number | null;
  qibSub: number | null;
  issueSizeCr: number;
  financials: IpoFinancials[];
  postIssuePe: number | null;
  peers: IpoPeerComparison[];
  status: IpoStatus;
}): ReturnType<typeof computeIpoScore> {
  const total = params.totalSub;
  const qib = params.qibSub;
  const demandScore =
    total !== null && total > 0
      ? Math.min(96, Math.round(45 + Math.log10(1 + total) * 24 + (qib && qib >= 2 ? 8 : 0)))
      : params.status === "upcoming"
        ? 50
        : 46;

  let financialScore = 50;
  if (params.financials.length >= 2) {
    const first = params.financials[0];
    const last = params.financials[params.financials.length - 1];
    const revGrowing = last.revenueCr > first.revenueCr;
    const profitable = last.patCr > 0;
    const patGrowing = last.patCr > first.patCr;
    financialScore = 44 + (revGrowing ? 14 : 0) + (profitable ? 20 : -8) + (patGrowing ? 10 : 0);
    financialScore = Math.max(25, Math.min(92, financialScore));
  }

  let valuationScore = 50;
  const validPeerPes = params.peers
    .map((p) => p.pe)
    .filter((x): x is number => typeof x === "number" && x > 0);
  if (params.postIssuePe !== null && params.postIssuePe > 0 && validPeerPes.length > 0) {
    const medianPeer = validPeerPes[Math.floor(validPeerPes.length / 2)];
    const discountPct = ((medianPeer - params.postIssuePe) / medianPeer) * 100;
    valuationScore = Math.max(30, Math.min(88, Math.round(58 + discountPct * 0.5)));
  }

  // Neutral baseline when unverified GMP is absent (never synthesize fake GMP)
  const gmpScore = 50;
  const structureScore =
    params.issueSizeCr >= 500
      ? 74
      : params.issueSizeCr >= 100
        ? 64
        : params.issueSizeCr > 0
          ? 56
          : 50;

  return computeIpoScore({
    demandScore,
    financialScore,
    valuationScore,
    gmpScore,
    structureScore,
  });
}

/** Convert an Upstox raw IPO record (+ optional detail enrichment) to InvestIQ's full `IPO` object. */
export function mapUpstoxRecordToIpo(
  raw: UpstoxRawIpoRecord,
  options: {
    detail?: UpstoxIpoDetail | null;
    todayIso?: string;
    fetchedAt?: string;
    nseOverride?: {
      qib?: number | null;
      nii?: number | null;
      retail?: number | null;
      total?: number | null;
    };
  } = {},
): IPO {
  const todayIso = options.todayIso ?? new Date().toISOString().slice(0, 10);
  const fetchedAt = options.fetchedAt ?? new Date().toISOString();
  const detail = options.detail ?? null;

  const category: IpoCategory =
    String(raw.issueType ?? "").toUpperCase() === "SME" ? "SME" : "MAINBOARD";
  const status = resolveUpstoxRecordStatus(raw, todayIso);
  const exchange = resolveExchange(raw, category);

  const minPrice = Math.max(0, Math.round(toFiniteNumber(raw.minimumPrice) ?? 0));
  const maxPrice = Math.max(
    0,
    Math.round(toFiniteNumber(raw.maximumPrice) ?? toFiniteNumber(raw.cutOffPrice) ?? minPrice),
  );
  const lotSize = Math.max(0, Math.round(toFiniteNumber(raw.lotSize) ?? 0));
  const minimumQuantity = Math.max(
    lotSize,
    Math.round(toFiniteNumber(raw.minimumQuantity) ?? lotSize),
  );
  const minInvestment = maxPrice > 0 && minimumQuantity > 0 ? maxPrice * minimumQuantity : 0;

  const priceBand =
    minPrice > 0 && maxPrice > 0
      ? minPrice === maxPrice
        ? `₹${maxPrice}`
        : `₹${minPrice} - ₹${maxPrice}`
      : "TBA";

  const issueSizeCr = toFiniteNumber(raw.issueSize) ?? 0;
  const issueSize = issueSizeCr > 0 ? `₹${issueSizeCr.toLocaleString("en-IN")} Cr` : "TBA";

  const openDate = extractIsoDate(raw.timeline?.applicationStartDate ?? raw.biddingStartDate);
  const closeDate = extractIsoDate(raw.timeline?.applicationEndDate ?? raw.biddingEndDate);
  const allotmentDate = extractIsoDate(
    raw.timeline?.allotmentDate ?? raw.timeline?.allotmentStartDate,
  );
  const listingDate = extractIsoDate(raw.timeline?.listingDate);
  const preApplyStartDate = extractIsoDate(raw.timeline?.preApplyStartDate);

  const rawTotalSub = toFiniteNumber(raw.totalSubscription);
  const qib = options.nseOverride?.qib ?? detail?.subscription.qib ?? null;
  const nii = options.nseOverride?.nii ?? detail?.subscription.nii ?? null;
  const retail = options.nseOverride?.retail ?? detail?.subscription.retail ?? null;
  const total = options.nseOverride?.total ?? detail?.subscription.total ?? rawTotalSub;

  const financials = detail?.financials ?? [];
  const peers = detail?.peers ?? [];
  const postIssuePe = detail?.postIssuePe ?? null;

  const scoring = buildScoreFromLiveMetrics({
    totalSub: total,
    qibSub: qib,
    issueSizeCr,
    financials,
    postIssuePe,
    peers,
    status,
  });

  const referencePrice = maxPrice > 0 ? maxPrice : 0;
  const scenarios =
    referencePrice > 0 && lotSize > 0
      ? calculateListingScenarios(referencePrice, lotSize, 0)
      : {
          downside: { price: 0, gainPct: 0, profitPerLot: 0 },
          base: { price: 0, gainPct: 0, profitPerLot: 0 },
          upside: { price: 0, gainPct: 0, profitPerLot: 0 },
        };

  const symbol = (
    raw.symbol?.trim() ||
    raw.slug?.split("-")[0] ||
    raw.name?.split(" ")[0] ||
    raw.ipoRefId
  )
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, "");

  const registrar = inferRegistrarName(
    raw.allotmentLinkUrl || detail?.allotmentUrl,
    detail?.registrar,
  );
  const allotmentUrl = raw.allotmentLinkUrl || detail?.allotmentUrl || "https://upstox.com/ipo/";
  const listingPrice = toFiniteNumber(raw.listingPrice);
  const listingGainPct = toFiniteNumber(raw.listingGain);
  const isPreApply = Boolean(status === "open" && openDate && todayIso < openDate);

  const demandText =
    total !== null && total > 0
      ? `Total live subscription at ${total.toFixed(2)}x${qib !== null ? ` (QIB ${qib}x, NII ${nii ?? "—"}x, Retail ${retail ?? "—"}x)` : ""}.`
      : isPreApply
        ? `Pre-apply window open on Upstox (bidding opens ${openDate}). Live demand ticks begin at 10:00 AM IST on issue open day.`
        : "Awaiting live exchange demand ticks (no synthetic subscription multiplier assumed).";

  const financialText =
    financials.length >= 2
      ? `Latest FY revenue ₹${financials[financials.length - 1].revenueCr.toLocaleString("en-IN")} Cr, PAT ₹${financials[financials.length - 1].patCr.toLocaleString("en-IN")} Cr from Upstox/DRHP filings.`
      : "Audited multi-year DRHP/RHP table pending extraction; neutral 50/100 baseline assigned.";

  const valuationText =
    postIssuePe !== null
      ? `Post-issue P/E at ${postIssuePe}x compared with listed sector peers.`
      : "Post-issue P/E multiple awaiting full prospectus valuation verification (neutral 50/100 baseline).";

  return {
    id: raw.ipoRefId,
    symbol,
    company: raw.name?.trim() || symbol,
    sector: raw.industry?.trim() || "Indian Equities",
    category,
    exchange,
    priceBand,
    minPrice,
    maxPrice,
    lotSize,
    minInvestment,
    minimumQuantity,
    issueSize,
    freshIssue: detail?.freshIssueText || "See RHP",
    ofs: detail?.ofsText || "See RHP",
    openDate: openDate || "TBA",
    closeDate: closeDate || "TBA",
    allotmentDate: allotmentDate || "TBA",
    listingDate: listingDate || "TBA",
    preApplyStartDate: preApplyStartDate || undefined,
    isPreApply,
    dailyWindow:
      raw.dailyStartTime && raw.dailyEndTime
        ? `${raw.dailyStartTime.slice(0, 5)} – ${raw.dailyEndTime.slice(0, 5)} IST`
        : "10:00 – 17:00 IST",
    status,
    gmp: null,
    gmpPct: null,
    estListingPrice: listingPrice ?? null,
    listingPrice,
    listingGainPct,
    gmpUpdated: fetchedAt,
    gmpSource: "Unavailable (not published by official exchange / Upstox feed)",
    subscription: {
      qib,
      nii,
      retail,
      total,
      updatedAt: fetchedAt,
    },
    registrar,
    allotmentUrl,
    rhpUrl: raw.rhpUrl || undefined,
    logoUrl: raw.mediaInfo?.logoUrl || undefined,
    upstoxSlug: raw.slug || undefined,
    upstoxUrl: raw.slug ? `https://upstox.com/ipo/${raw.slug}/` : UPSTOX_IPO_HOME_URL,
    dataUpdatedAt: fetchedAt,
    dataSourceLabel: "Upstox Real-Time IPO Desk + NSE/SEBI",
    aiScore: scoring.score,
    recommendation: scoring.recommendation,
    confidence: detail && total !== null ? "Medium" : "Low",
    factors: {
      demand: {
        score: scoring.score
          ? Math.min(96, Math.round(total && total > 0 ? 45 + Math.log10(1 + total) * 24 : 48))
          : 48,
        weight: 0.3,
        rationale: demandText,
      },
      financials: {
        score:
          financials.length >= 2 ? (financials[financials.length - 1].patCr > 0 ? 70 : 42) : 50,
        weight: 0.25,
        rationale: financialText,
      },
      valuation: { score: 50, weight: 0.2, rationale: valuationText },
      gmp: {
        score: 50,
        weight: 0.15,
        rationale:
          "Unverified grey market premium omitted cleanly — only official Upstox/exchange issue metrics used.",
      },
      structure: {
        score: issueSizeCr >= 500 ? 74 : issueSizeCr >= 100 ? 64 : 56,
        weight: 0.1,
        rationale: `Issue size ${issueSize} · Lot ${lotSize > 0 ? `${lotSize} shares (Min Qty ${minimumQuantity})` : "TBA"} · Exchange ${exchange}.`,
      },
    },
    scenarios,
    aboutCompany:
      detail?.aboutSummary ||
      `${raw.name?.trim() || symbol} (${raw.industry?.trim() || "Indian issuer"}) listed via Upstox real-time IPO desk (${exchange}). Refer to official RHP/DRHP before applying.`,
    businessModel: `${category} issue listed for ${exchange} under ${raw.industry?.trim() || "general corporate"} sector.`,
    strengths:
      detail?.strengths && detail.strengths.length > 0
        ? detail.strengths
        : [
            `Official ${exchange} ${category} offering tracked live via Upstox IPO desk.`,
            ...(raw.rhpUrl
              ? ["Official DRHP/RHP prospectus linked directly for filing verification."]
              : []),
          ],
    risks:
      detail?.risks && detail.risks.length > 0
        ? detail.risks
        : [
            "Unofficial GMP is excluded — rely on QIB/NII subscription progression and audited DRHP financials.",
            ...(isPreApply
              ? [`Pre-apply window active prior to ${openDate} exchange book-building start.`]
              : []),
          ],
    financials,
    peers,
    useOfProceeds:
      detail?.useOfProceeds && detail.useOfProceeds.length > 0
        ? detail.useOfProceeds
        : ["Refer to Objects of the Issue section in the attached RHP/DRHP."],
    postIssuePe,
  };
}

let listCache: { time: number; data: UpstoxIpoFeedResult } | null = null;
const detailCache = new Map<string, { time: number; data: UpstoxIpoDetail | null }>();
const LIST_CACHE_TTL_MS = 60 * 1000;
const DETAIL_CACHE_TTL_MS = 3 * 60 * 1000;

/** Fetch live IPO catalogue directly from `https://upstox.com/ipo/`. */
export async function fetchLiveUpstoxIpoList(force = false): Promise<UpstoxIpoFeedResult> {
  if (!force && listCache && Date.now() - listCache.time < LIST_CACHE_TTL_MS) {
    return listCache.data;
  }
  const res = await fetch(UPSTOX_IPO_HOME_URL, {
    headers: REQUEST_HEADERS,
    signal: AbortSignal.timeout(7500),
  });
  if (!res.ok) {
    throw new Error(`Upstox IPO feed HTTP ${res.status}`);
  }
  const html = await res.text();
  const parsed = parseUpstoxIpoListHtml(html);
  if (parsed.records.length === 0) {
    throw new Error("Upstox IPO page returned zero parsable records");
  }
  listCache = { time: Date.now(), data: parsed };
  return parsed;
}

/** Fetch detailed QIB/NII/Retail subscription + financials + RHP highlights for a single Upstox IPO slug. */
export async function fetchUpstoxIpoDetail(
  slug: string,
  force = false,
): Promise<UpstoxIpoDetail | null> {
  if (!slug) return null;
  const cached = detailCache.get(slug);
  if (!force && cached && Date.now() - cached.time < DETAIL_CACHE_TTL_MS) {
    return cached.data;
  }
  try {
    const res = await fetch(`https://upstox.com/ipo/${encodeURIComponent(slug)}/`, {
      headers: REQUEST_HEADERS,
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) return null;
    const html = await res.text();
    const parsed = parseUpstoxIpoDetailHtml(html, slug);
    detailCache.set(slug, { time: Date.now(), data: parsed });
    return parsed;
  } catch {
    return cached?.data ?? null;
  }
}
