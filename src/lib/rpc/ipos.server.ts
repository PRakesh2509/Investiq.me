import { createServerFn } from "../server-fn.server.ts";
import {
  calculateListingScenarios,
  computeIpoScore,
  resolveIpoStatus,
  VERIFIED_IPOS,
  type IPO,
} from "../ipos";

// NSE requires a homepage hit first to set cookies before the JSON API responds.
async function nseFetch(path: string): Promise<any> {
  const headers: Record<string, string> = {
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36",
    Accept: "application/json, text/plain, */*",
    "Accept-Language": "en-US,en;q=0.9",
    Referer: "https://www.nseindia.com/market-data/all-upcoming-issues-ipo",
  };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const prime = await fetch("https://www.nseindia.com/market-data/all-upcoming-issues-ipo", {
      headers: { "User-Agent": headers["User-Agent"], Accept: "text/html" },
      signal: controller.signal,
    });
    if (!prime.ok) throw new Error(`NSE prime HTTP ${prime.status}`);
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
    const res = await fetch(`https://www.nseindia.com${path}`, {
      headers: { ...headers, Cookie: cookie },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`NSE ${path} HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

// Parse "23-Jul-2026" → ISO YYYY-MM-DD
function parseNseDate(s: string): string {
  if (!s) return "";
  const [d, mon, y] = s.split("-");
  const months: Record<string, string> = {
    Jan: "01",
    Feb: "02",
    Mar: "03",
    Apr: "04",
    May: "05",
    Jun: "06",
    Jul: "07",
    Aug: "08",
    Sep: "09",
    Oct: "10",
    Nov: "11",
    Dec: "12",
  };
  return `${y}-${months[mon] ?? "01"}-${(d || "01").padStart(2, "0")}`;
}

export const getLiveIpos = createServerFn({ method: "GET" }).handler(
  async (): Promise<{
    ok: boolean;
    ipos: IPO[];
    error?: string;
    source?: "upstox" | "nse" | "curated";
    fetchedAt?: string;
    provider_ipo_endpoint_supported: boolean;
  }> => {
    try {
      const { fetchLiveUpstoxIpoList, fetchUpstoxIpoDetail, mapUpstoxRecordToIpo } =
        await import("../upstox-ipo-feed.server");
      const { getUnifiedUpstoxStatus } = await import("../upstox-token-store.server");

      const [upstoxFeed, nseCurrent] = await Promise.all([
        fetchLiveUpstoxIpoList(false).catch(() => null),
        nseFetch("/api/ipo-current-issue").catch(() => []),
      ]);

      // Optional NSE QIB/NII/Retail breakdown map (when reachable)
      const nseCategoryMap = new Map<
        string,
        { qib?: number | null; nii?: number | null; retail?: number | null; total?: number | null }
      >();
      if (Array.isArray(nseCurrent)) {
        for (const row of nseCurrent) {
          const sym = String(row?.symbol ?? "")
            .toUpperCase()
            .trim();
          if (!sym) continue;
          const entry = nseCategoryMap.get(sym) ?? {};
          const mult = Number(row?.noOfTime ?? 0);
          const cat = String(row?.category ?? "").toLowerCase();
          if (Number.isFinite(mult) && mult >= 0) {
            if (cat.includes("qib")) entry.qib = +mult.toFixed(2);
            else if (cat.includes("nii") || cat.includes("non institutional"))
              entry.nii = +mult.toFixed(2);
            else if (cat.includes("retail")) entry.retail = +mult.toFixed(2);
            else if (!cat || cat === "total") entry.total = +mult.toFixed(2);
          }
          nseCategoryMap.set(sym, entry);
        }
      }

      if (upstoxFeed && upstoxFeed.records.length > 0) {
        const todayIso = new Date().toISOString().slice(0, 10);
        // Enrich active Open + recent Closed IPOs with category subscription, 3-yr financials, and strengths
        const prioritySlugs = upstoxFeed.records
          .filter((r) => {
            const s = String(r.status || "").toLowerCase();
            return (s === "open" || s === "closed") && Boolean(r.slug);
          })
          .slice(0, 10)
          .map((r) => r.slug!);

        const detailEntries = await Promise.allSettled(
          prioritySlugs.map(
            async (slug) => [slug, await fetchUpstoxIpoDetail(slug, false)] as const,
          ),
        );
        const detailMap = new Map<string, Awaited<ReturnType<typeof fetchUpstoxIpoDetail>>>();
        for (const res of detailEntries) {
          if (res.status === "fulfilled" && res.value[1]) {
            detailMap.set(res.value[0], res.value[1]);
          }
        }

        const mapped = upstoxFeed.records.map((rec) => {
          const sym = String(rec.symbol ?? "")
            .toUpperCase()
            .trim();
          return mapUpstoxRecordToIpo(rec, {
            detail: rec.slug ? detailMap.get(rec.slug) : null,
            todayIso,
            fetchedAt: upstoxFeed.fetchedAt,
            nseOverride: sym ? nseCategoryMap.get(sym) : undefined,
          });
        });

        const statusOrder: Record<string, number> = {
          open: 0,
          upcoming: 1,
          closed: 2,
          allotted: 3,
          listed: 4,
        };
        mapped.sort((a, b) => {
          const diff = (statusOrder[a.status] ?? 9) - (statusOrder[b.status] ?? 9);
          if (diff !== 0) return diff;
          if (a.status === "upcoming") {
            return (a.openDate === "TBA" ? "9999" : a.openDate).localeCompare(
              b.openDate === "TBA" ? "9999" : b.openDate,
            );
          }
          return (b.openDate === "TBA" ? "" : b.openDate).localeCompare(
            a.openDate === "TBA" ? "" : a.openDate,
          );
        });

        const upstoxConnected = getUnifiedUpstoxStatus().authStatus === "CONNECTED";
        return {
          ok: true,
          ipos: mapped,
          source: "upstox",
          fetchedAt: upstoxFeed.fetchedAt,
          provider_ipo_endpoint_supported: upstoxConnected,
        };
      }
    } catch {
      // Fall through cleanly to emergency fallback only when live Upstox feed is unreachable
    }

    const fallbackIpos: IPO[] = VERIFIED_IPOS.map((m) => ({ ...m, status: resolveIpoStatus(m) }));
    return {
      ok: true,
      ipos: fallbackIpos,
      source: "curated",
      fetchedAt: new Date().toISOString(),
      provider_ipo_endpoint_supported: false,
    };
  },
);
