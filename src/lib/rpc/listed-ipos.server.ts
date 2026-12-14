import { createServerFn } from "../server-fn.server.ts";
import { fetchUpstoxQuote } from "../upstox.server.ts";

export type ListedIpo = {
  symbol: string;
  company: string;
  issuePrice: number;
  listingDate: string; // ISO
  price: number | null;
  changeAbs: number | null;
  changePct: number | null;
  dayChangePct: number | null;
};

const NSE_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36";

async function nsePastIssues(): Promise<any[]> {
  const prime = await fetch("https://www.nseindia.com/market-data/all-upcoming-issues-ipo", {
    headers: { "User-Agent": NSE_UA, Accept: "text/html" },
  });
  const cookie =
    prime.headers
      .getSetCookie?.()
      ?.map((c) => c.split(";")[0])
      .join("; ") ??
    prime.headers
      .get("set-cookie")
      ?.split(",")
      .map((c) => c.split(";")[0])
      .join("; ") ??
    "";
  const res = await fetch("https://www.nseindia.com/api/public-past-issues", {
    headers: {
      "User-Agent": NSE_UA,
      Accept: "application/json, text/plain, */*",
      Referer: "https://www.nseindia.com/market-data/all-upcoming-issues-ipo",
      Cookie: cookie,
    },
  });
  if (!res.ok) throw new Error(`NSE past-issues HTTP ${res.status}`);
  const json = await res.json();
  return Array.isArray(json) ? json : [];
}

const MONTHS: Record<string, string> = {
  JAN: "01",
  FEB: "02",
  MAR: "03",
  APR: "04",
  MAY: "05",
  JUN: "06",
  JUL: "07",
  AUG: "08",
  SEP: "09",
  OCT: "10",
  NOV: "11",
  DEC: "12",
};

function parseNseDate(s: string): string {
  if (!s || s === "-") return "";
  const [d, mon, y] = s.split("-");
  if (!d || !mon || !y) return "";
  return `${y}-${MONTHS[mon.toUpperCase()] ?? "01"}-${d.padStart(2, "0")}`;
}

async function liveIpoPrice(
  symbol: string,
): Promise<{ price: number | null; dayChangePct: number | null }> {
  try {
    const q = await fetchUpstoxQuote(symbol);
    if (!q || q.price <= 0) return { price: null, dayChangePct: null };
    return { price: q.price, dayChangePct: q.changePct };
  } catch {
    return { price: null, dayChangePct: null };
  }
}

const FALLBACK_RECENT_LISTED: Array<{
  symbol: string;
  company: string;
  issuePrice: number;
  listingDate: string;
}> = [
  {
    symbol: "HYUNDAI",
    company: "Hyundai Motor India Ltd",
    issuePrice: 1960,
    listingDate: "2024-10-22",
  },
  {
    symbol: "WAAREEENER",
    company: "Waaree Energies Ltd",
    issuePrice: 1503,
    listingDate: "2024-10-28",
  },
  { symbol: "SWIGGY", company: "Swiggy Ltd", issuePrice: 390, listingDate: "2024-11-13" },
  {
    symbol: "AFCONS",
    company: "Afcons Infrastructure Ltd",
    issuePrice: 463,
    listingDate: "2024-11-04",
  },
  {
    symbol: "BAJAJHFL",
    company: "Bajaj Housing Finance Ltd",
    issuePrice: 70,
    listingDate: "2024-09-16",
  },
  {
    symbol: "PREMIERENE",
    company: "Premier Energies Ltd",
    issuePrice: 450,
    listingDate: "2024-09-03",
  },
  {
    symbol: "OLAELEC",
    company: "Ola Electric Mobility Ltd",
    issuePrice: 76,
    listingDate: "2024-08-09",
  },
  {
    symbol: "NORTHARC",
    company: "Northern Arc Capital Ltd",
    issuePrice: 263,
    listingDate: "2024-09-24",
  },
  {
    symbol: "ARKADE",
    company: "Arkade Developers Ltd",
    issuePrice: 128,
    listingDate: "2024-09-24",
  },
  { symbol: "KRN", company: "KRN Heat Exchanger Ltd", issuePrice: 220, listingDate: "2024-10-03" },
  { symbol: "MANBA", company: "Manba Finance Ltd", issuePrice: 120, listingDate: "2024-09-30" },
  {
    symbol: "GARUDA",
    company: "Garuda Construction and Engineering Ltd",
    issuePrice: 95,
    listingDate: "2024-10-15",
  },
  {
    symbol: "WCIL",
    company: "Western Carriers India Ltd",
    issuePrice: 172,
    listingDate: "2024-09-24",
  },
  {
    symbol: "IREDA",
    company: "Indian Renewable Energy Dev Agency",
    issuePrice: 32,
    listingDate: "2023-11-29",
  },
  {
    symbol: "TATATECH",
    company: "Tata Technologies Ltd",
    issuePrice: 500,
    listingDate: "2023-11-30",
  },
  {
    symbol: "JYOTICNC",
    company: "Jyoti CNC Automation Ltd",
    issuePrice: 331,
    listingDate: "2024-01-16",
  },
];

let listedCache: { time: number; data: ListedIpo[] } | null = null;
const CACHE_TTL_MS = 2 * 60 * 1000; // 2 minutes for live listed performance

export const getListedIpos = createServerFn({ method: "GET" }).handler(
  async (): Promise<{
    ok: boolean;
    listed: ListedIpo[];
    source?: string;
    fetchedAt?: string;
    error?: string;
  }> => {
    if (listedCache && Date.now() - listedCache.time < CACHE_TTL_MS) {
      return { ok: true, listed: listedCache.data, source: "upstox-ipo-live" };
    }

    try {
      const { fetchLiveUpstoxIpoList } = await import("../upstox-ipo-feed.server");
      const [upstoxResult, nseRows] = await Promise.all([
        fetchLiveUpstoxIpoList().catch(() => null),
        nsePastIssues().catch(() => []),
      ]);

      const combined: Array<{
        symbol: string;
        company: string;
        issuePrice: number;
        listingDate: string;
        listingPriceHint?: number | null;
        listingGainPctHint?: number | null;
      }> = [];
      const seenSyms = new Set<string>();

      if (upstoxResult) {
        for (const r of upstoxResult.records) {
          if (String(r.status || "").toLowerCase() !== "listed") continue;
          const sym = String(r.symbol || r.slug || "")
            .toUpperCase()
            .trim();
          const issuePrice = Number(r.cutOffPrice ?? r.maximumPrice ?? r.minimumPrice ?? 0);
          const listingDate = String(r.timeline?.listingDate ?? r.biddingEndDate ?? "").slice(
            0,
            10,
          );
          if (!sym || !Number.isFinite(issuePrice) || issuePrice <= 0) continue;
          seenSyms.add(sym);
          combined.push({
            symbol: sym,
            company: String(r.name || sym),
            issuePrice,
            listingDate: listingDate || new Date().toISOString().slice(0, 10),
            listingPriceHint:
              typeof r.listingPrice === "number" && r.listingPrice > 0 ? r.listingPrice : null,
            listingGainPctHint: typeof r.listingGain === "number" ? r.listingGain : null,
          });
        }
      }

      const nseCleaned = (Array.isArray(nseRows) ? nseRows : [])
        .map((r: any) => {
          const issuePrice = Number(String(r?.issuePrice ?? "").replace(/[^\d.]/g, ""));
          const listingDate = parseNseDate(String(r?.listingDate ?? ""));
          if (!r?.symbol || !listingDate || !Number.isFinite(issuePrice) || issuePrice <= 0)
            return null;
          const sym = String(r.symbol).toUpperCase();
          if (/\d/.test(sym) || issuePrice >= 10000 || seenSyms.has(sym)) return null;
          seenSyms.add(sym);
          return {
            symbol: sym,
            company: String(r.company ?? r.symbol),
            issuePrice,
            listingDate,
          };
        })
        .filter(Boolean) as Array<{
        symbol: string;
        company: string;
        issuePrice: number;
        listingDate: string;
      }>;

      combined.push(...nseCleaned);
      combined.sort((a, b) => b.listingDate.localeCompare(a.listingDate));
      const targetList = combined.length > 0 ? combined.slice(0, 30) : FALLBACK_RECENT_LISTED;

      const withPrices = await Promise.all(
        targetList.map(async (r) => {
          const { price: livePrice, dayChangePct } = await liveIpoPrice(r.symbol);
          const price =
            livePrice ??
            ("listingPriceHint" in r && typeof r.listingPriceHint === "number"
              ? r.listingPriceHint
              : null);

          const changeAbs = price != null ? +(price - r.issuePrice).toFixed(2) : null;
          const changePct =
            price != null
              ? +(((price - r.issuePrice) / r.issuePrice) * 100).toFixed(2)
              : "listingGainPctHint" in r && typeof r.listingGainPctHint === "number"
                ? +r.listingGainPctHint.toFixed(2)
                : null;
          return {
            symbol: r.symbol,
            company: r.company,
            issuePrice: r.issuePrice,
            listingDate: r.listingDate,
            price,
            changeAbs,
            changePct,
            dayChangePct,
          } satisfies ListedIpo;
        }),
      );

      listedCache = { time: Date.now(), data: withPrices };
      return {
        ok: true,
        listed: withPrices,
        source: upstoxResult
          ? "upstox-ipo-live"
          : nseCleaned.length > 0
            ? "nse-past-issues"
            : "curated-fallback",
        fetchedAt: upstoxResult?.fetchedAt ?? new Date().toISOString(),
      };
    } catch (e) {
      if (listedCache) return { ok: true, listed: listedCache.data, source: "upstox-ipo-cache" };
      return { ok: false, listed: [], error: (e as Error).message };
    }
  },
);
