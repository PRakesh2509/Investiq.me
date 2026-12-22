import { useCallback, useEffect, useRef, useState } from "react";
import {
  getTerminalBars,
  getTerminalMarketData,
  type WorkstationBar,
} from "@/lib/terminal-workstation.functions";
import {
  getFnoWorkstationIntelligence,
  type FnoIntelligenceData,
} from "@/lib/fno-intelligence.functions";
import type { DataQualityFlags } from "@/components/DataQualityBadges";
import { REFRESH_INTERVAL_MS, type TF } from "./constants";
import type { WorkstationData } from "./types";

/**
 * Loads live quote, candles and AI intelligence for the workstation from the server only.
 * No client-side price generation: when the server fails the previous server payload is
 * kept (flagged stale) or an explicit error is surfaced.
 */
export function useWorkstationFeed(instrument: string, tf: TF) {
  const fetchMarketData = getTerminalMarketData;
  const fetchBars = getTerminalBars;
  const fetchIntelligence = getFnoWorkstationIntelligence;

  const [data, setData] = useState<WorkstationData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [intelligence, setIntelligence] = useState<FnoIntelligenceData | null>(null);
  const [intelligenceError, setIntelligenceError] = useState<string | null>(null);

  const [bars, setBars] = useState<WorkstationBar[]>([]);
  const [barsFlags, setBarsFlags] = useState<DataQualityFlags | null>(null);
  const [barsLoading, setBarsLoading] = useState(true);
  const [barsError, setBarsError] = useState<string | null>(null);
  const [selectedExpiry, setSelectedExpiry] = useState<string | undefined>(undefined);

  // Guards against late responses for a previously selected instrument or expiry.
  const activeInstrument = useRef(instrument);
  activeInstrument.current = instrument;
  const activeExpiry = useRef(selectedExpiry);
  activeExpiry.current = selectedExpiry;

  const loadIntelligence = useCallback(
    async (
      inst: string,
      spot: number,
      changePct: number,
      dir: "CALL" | "PUT" | "NEUTRAL",
      forceRefresh?: boolean,
    ) => {
      try {
        const res = await fetchIntelligence({
          data: {
            instrument: inst,
            spotPrice: spot,
            changePct,
            intendedDirection: dir,
            forceRefresh,
          },
        });
        if (res && activeInstrument.current === inst) {
          setIntelligence(res);
          setIntelligenceError(null);
        }
      } catch (e) {
        if (activeInstrument.current === inst) {
          setIntelligenceError(
            e instanceof Error && e.message
              ? e.message
              : "Could not load F&O intelligence & candidate rankings.",
          );
        }
      }
    },
    [fetchIntelligence],
  );

  const loadData = useCallback(
    async (inst: string, forceRefresh = false, expiryOverride?: string) => {
      setIsRefreshing(true);
      const expiryArg = expiryOverride !== undefined ? expiryOverride : activeExpiry.current;
      try {
        const res = await fetchMarketData({
          data: { instrument: inst, expiry: expiryArg || undefined },
        });
        if (activeInstrument.current !== inst) return;
        if (res?.ok) {
          setData(res as WorkstationData);
          setError(null);
          setUpdatedAt(res.asOf && res.asOf > 0 ? res.asOf : Date.now());
          // Only patch the open bar when quote is positive, live, and during an open market session.
          if (
            res.spotPrice > 0 &&
            res.isMarketOpen &&
            res.freshnessStatus === "LIVE" &&
            !res.isSimulated
          ) {
            setBars((prev) => {
              if (!prev.length) return prev;
              const last = prev[prev.length - 1];
              return [
                ...prev.slice(0, -1),
                {
                  ...last,
                  high: Math.max(last.high, res.spotPrice),
                  low: Math.min(last.low, res.spotPrice),
                  close: res.spotPrice,
                },
              ];
            });
          }
          const callOrPut: "CALL" | "PUT" | "NEUTRAL" = res.direction.includes("CALL")
            ? "CALL"
            : res.direction.includes("PUT")
              ? "PUT"
              : "NEUTRAL";
          void loadIntelligence(inst, res.spotPrice, res.changePct, callOrPut, forceRefresh);
        } else {
          setError("Live market data is unavailable right now.");
        }
      } catch (e) {
        if (activeInstrument.current !== inst) return;
        setError(e instanceof Error && e.message ? e.message : "Failed to load live market data.");
      } finally {
        if (activeInstrument.current === inst) setIsRefreshing(false);
      }
    },
    [fetchMarketData, loadIntelligence],
  );

  // Candles: reload when instrument or timeframe changes.
  useEffect(() => {
    let alive = true;
    setBars([]);
    setBarsFlags(null);
    setBarsError(null);
    setBarsLoading(true);
    fetchBars({ data: { instrument, timeframe: tf } })
      .then((res) => {
        if (!alive) return;
        if (res?.ok && res.bars?.length) {
          setBars(res.bars);
          setBarsFlags(res as unknown as DataQualityFlags);
        } else {
          setBarsError("No chart data available for this instrument and timeframe.");
        }
      })
      .catch((e) => {
        if (alive)
          setBarsError(e instanceof Error && e.message ? e.message : "Chart data failed to load.");
      })
      .finally(() => {
        if (alive) setBarsLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [instrument, tf, fetchBars]);

  // Quote + intelligence: load on instrument/expiry change and poll.
  useEffect(() => {
    setSelectedExpiry(undefined);
    activeExpiry.current = undefined;
    setData(null);
    setError(null);
    setUpdatedAt(null);
    setIntelligence(null);
    setIntelligenceError(null);
    void loadData(instrument, false, undefined);
    const id = setInterval(() => void loadData(instrument), REFRESH_INTERVAL_MS);
    return () => clearInterval(id);
  }, [instrument, loadData]);

  const selectExpiry = useCallback(
    (exp: string) => {
      const next = exp.trim() || undefined;
      setSelectedExpiry(next);
      activeExpiry.current = next;
      void loadData(instrument, true, next);
    },
    [instrument, loadData],
  );

  const refresh = useCallback(
    (force = false) => loadData(instrument, force),
    [instrument, loadData],
  );

  return {
    data,
    error,
    updatedAt,
    isRefreshing,
    intelligence,
    intelligenceError,
    bars,
    barsFlags,
    barsLoading,
    barsError,
    selectedExpiry,
    setSelectedExpiry: selectExpiry,
    refresh,
  };
}
