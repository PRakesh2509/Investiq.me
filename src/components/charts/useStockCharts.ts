import { useCallback, useEffect, useRef, useState } from "react";
import { getLiveStockChart, type StockChartMeta } from "@/lib/indian-stocks.functions";
import { getQuantApiBase } from "@/lib/quant-client";
import type { INTERVALS, Point } from "./constants";
import type { Financials, Fundamentals, News, SectorAllocationData } from "./types";

type IntervalOption = (typeof INTERVALS)[number];

/**
 * Price series (Upstox Market Data API / Authorized Feed) plus optional stock intelligence
 * metadata when the Python Quant Engine is reachable. Only real server data is returned.
 */
export function useStockCharts(symbol: string, interval: IntervalOption, live: boolean) {
  const [data, setData] = useState<Point[]>([]);
  const [stockMeta, setStockMeta] = useState<StockChartMeta | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedSource, setFeedSource] = useState<string>("Checking Upstox Feed...");
  const [statusCode, setStatusCode] = useState<string | null>(null);
  const [isSimulated, setIsSimulated] = useState(false);
  const [fund, setFund] = useState<Fundamentals | null>(null);
  const [fin, setFin] = useState<Financials | null>(null);
  const [news, setNews] = useState<News | null>(null);
  const [sectorData, setSectorData] = useState<SectorAllocationData | null>(null);

  const fetchLiveChart = getLiveStockChart;
  const requestId = useRef(0);

  const load = useCallback(async () => {
    const id = ++requestId.current;
    setLoading(true);
    try {
      const res = await fetchLiveChart({
        data: { symbol, range: interval.range, interval: interval.interval },
      });
      if (id !== requestId.current) return;
      if (res.ok && res.points.length) {
        setData(res.points);
        if (res.meta) setStockMeta(res.meta);
        setFeedSource(res.feedSource || "Upstox Live Direct Feed");
        setStatusCode("CONNECTED");
        setIsSimulated(Boolean(res.isSimulated));
        setError(null);
        return;
      }
      setFeedSource(res.feedSource || "Upstox Feed Unavailable");
      setStatusCode(res.statusCode || null);
      setError(res.error || `Live price data for ${symbol} is unavailable from Upstox.`);
    } catch (e) {
      if (id !== requestId.current) return;
      setError(e instanceof Error && e.message ? e.message : `Could not load ${symbol}.`);
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, [symbol, interval, fetchLiveChart]);

  useEffect(() => {
    setData([]);
    setStockMeta(null);
    setError(null);
    setFund(null);
    setFin(null);
    setNews(null);
    setSectorData(null);
  }, [symbol]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!live) return;
    const id = window.setInterval(() => void load(), 10_000);
    return () => window.clearInterval(id);
  }, [live, load]);

  useEffect(() => {
    let cancelled = false;
    const cleanSym = symbol.replace(/\.NS$/i, "").replace(/\.BO$/i, "").replace(/^\^/, "");
    const quantBase = getQuantApiBase();
    if (!quantBase) {
      setFund({ ok: false, error: "Stock fundamentals metadata pending live feed." });
      setFin({ ok: false, error: "Quarterly statements not configured on Worker." });
      setNews({ ok: false, items: [] });
      setSectorData({ ok: false, sectorWeightings: [] });
      return;
    }

    (async () => {
      try {
        const res = await fetch(`${quantBase}/api/stocks/${encodeURIComponent(cleanSym)}/intelligence`, {
          signal: AbortSignal.timeout(5000),
        });
        if (cancelled) return;
        if (res.ok) {
          const payload = (await res.json()) as Record<string, unknown>;
          const f = payload.fundamentals as Record<string, unknown> | undefined;
          setFund(
            f
              ? {
                  ok: true,
                  name: typeof f.name === "string" ? f.name : cleanSym,
                  sector: typeof f.sector === "string" ? f.sector : undefined,
                  summary: typeof f.summary === "string" ? f.summary : undefined,
                  peTTM: typeof f.pe_ttm === "number" ? f.pe_ttm : undefined,
                  pbRatio: typeof f.pb_ratio === "number" ? f.pb_ratio : undefined,
                  roe: typeof f.roe === "number" ? f.roe : undefined,
                  marketCap: typeof f.market_cap === "number" ? f.market_cap : undefined,
                }
              : { ok: false, error: "Fundamentals unavailable" },
          );
          setFin({ ok: false });
          setNews({ ok: false, items: [] });
          setSectorData({
            ok: Boolean(f?.sector),
            name: cleanSym,
            sectorWeightings: f?.sector ? [{ name: String(f.sector), pct: 100 }] : [],
          });
          return;
        }
      } catch {
        /* ignore optional python stock intelligence errors */
      }
      if (!cancelled) {
        setFund({ ok: false });
        setFin({ ok: false });
        setNews({ ok: false, items: [] });
        setSectorData({ ok: false, sectorWeightings: [] });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [symbol]);

  return {
    data,
    stockMeta,
    loading,
    error,
    feedSource,
    setFeedSource,
    statusCode,
    isSimulated,
    fund,
    fin,
    news,
    sectorData,
    reload: load,
  };
}
