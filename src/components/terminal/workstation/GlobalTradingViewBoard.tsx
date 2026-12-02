import { useCallback, useEffect, useState } from "react";
import { ArrowDown, ArrowUp, Clock, RefreshCw, TrendingUp } from "lucide-react";
import TVWidget from "@/components/tradingview/TVWidget";
import {
  getGlobalTradingViewBoard,
  WORKSTATION_INSTRUMENTS,
  type GlobalTvBoardPayload,
} from "@/lib/terminal-workstation.functions";

export function GlobalTradingViewBoard({
  activeInstrument,
  onSelectInstrument,
}: {
  activeInstrument: string;
  onSelectInstrument: (inst: string) => void;
}) {
  const [board, setBoard] = useState<GlobalTvBoardPayload | null>(null);
  const [loading, setLoading] = useState<boolean>(true);

  const load = useCallback(async (force = false) => {
    setLoading(true);
    try {
      const res = await getGlobalTradingViewBoard({ data: { force } });
      setBoard(res);
    } catch {
      /* ignore transient fetch errors */
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(false);
    const id = window.setInterval(() => void load(false), 15_000);
    return () => window.clearInterval(id);
  }, [load]);

  const activeCfg = WORKSTATION_INSTRUMENTS[activeInstrument] ?? WORKSTATION_INSTRUMENTS["S&P 500"];

  return (
    <div className="space-y-4">
      <section className="rounded-2xl border border-cyan-500/30 bg-surface/60 p-4 space-y-4 shadow-lg backdrop-blur">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
          <div className="flex items-center gap-2.5">
            <TrendingUp className="h-4 w-4 text-cyan-400" />
            <div>
              <h3 className="font-display text-sm font-semibold tracking-tight">
                Global US Indices — TradingView Direct Live Analysis &amp; Best Trades
              </h3>
              <p className="text-[11px] font-mono text-muted-foreground">
                {board?.session.sessionText ?? "Connecting to TradingView live scanner…"} · US
                Regular Session: 9:30 AM – 4:00 PM ET
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 text-xs font-mono">
            {board?.session && (
              <span
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-semibold ${
                  board.session.isRegularOpen
                    ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-400"
                    : "border-cyan-500/40 bg-cyan-500/10 text-cyan-300"
                }`}
              >
                <Clock className="h-3 w-3" />
                {board.session.etTimeString}
              </span>
            )}
            <button
              type="button"
              onClick={() => void load(true)}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background/60 px-2.5 py-1 text-[11px] hover:bg-accent disabled:opacity-50"
            >
              <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin text-cyan-400" : ""}`} />
              Sync TradingView
            </button>
          </div>
        </div>

        {!board?.ok || !board.items.length ? (
          <div className="rounded-xl border border-border bg-background/40 p-6 text-center text-xs text-muted-foreground">
            {board?.error ?? "Loading live S&P 500, NASDAQ 100 & DOW JONES data from TradingView…"}
          </div>
        ) : (
          <div className="grid gap-3 lg:grid-cols-3">
            {board.items.map((item) => {
              const isSelected = item.instrument === activeInstrument;
              const isCall = item.direction === "BUY CALL";
              const isPut = item.direction === "BUY PUT";
              return (
                <button
                  key={item.instrument}
                  type="button"
                  onClick={() => onSelectInstrument(item.instrument)}
                  className={`text-left rounded-xl border p-3.5 space-y-2.5 transition ${
                    isSelected
                      ? "border-cyan-400 bg-cyan-950/20 shadow-glow"
                      : "border-border bg-background/50 hover:border-cyan-500/40"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
                        {item.tvScannerTicker} · {item.tag}
                      </div>
                      <div className="font-display text-base font-bold text-foreground">
                        {item.instrument}
                      </div>
                    </div>
                    <div className="text-right font-mono">
                      <div className="text-sm font-bold text-foreground">
                        ${item.price.toLocaleString("en-US", { minimumFractionDigits: 2 })}
                      </div>
                      <div
                        className={`text-[11px] font-semibold ${
                          item.changePct >= 0 ? "text-emerald-400" : "text-rose-400"
                        }`}
                      >
                        {item.changePct >= 0 ? "+" : ""}
                        {item.changePct.toFixed(2)}%
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-1.5 text-[10px] font-mono">
                    <span
                      className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-bold ${
                        isCall
                          ? "bg-emerald-500/15 text-emerald-400 border border-emerald-500/40"
                          : isPut
                            ? "bg-rose-500/15 text-rose-400 border border-rose-500/40"
                            : "bg-amber-500/15 text-amber-300 border border-amber-500/40"
                      }`}
                    >
                      {isCall ? (
                        <ArrowUp className="h-3 w-3" />
                      ) : isPut ? (
                        <ArrowDown className="h-3 w-3" />
                      ) : null}
                      {item.actionText}
                    </span>
                    <span className="rounded border border-border bg-surface/70 px-1.5 py-0.5 text-muted-foreground">
                      TV: {item.tvRatingLabel} ·{" "}
                      {item.confidenceScore > 0 ? `${item.confidenceScore}%` : item.grade}
                    </span>
                  </div>

                  <div className="grid grid-cols-3 gap-1.5 rounded-lg bg-surface/70 p-2 font-mono text-[10px]">
                    <div>Entry ${item.spotEntry.toFixed(2)}</div>
                    <div className="text-emerald-400">TP1 ${item.tp1.toFixed(2)}</div>
                    <div className="text-rose-400">SL ${item.stopLoss.toFixed(2)}</div>
                    <div>RSI 5m: {item.rsi5m ?? "—"}</div>
                    <div>VWAP: {item.vwap5m ?? "—"}</div>
                    <div>
                      Fut:{" "}
                      {item.futuresChangePct !== null
                        ? `${item.futuresChangePct >= 0 ? "+" : ""}${item.futuresChangePct}%`
                        : "—"}
                    </div>
                  </div>

                  <div className="text-[10px] font-mono text-muted-foreground truncate">
                    Best Contract: <strong className="text-foreground">{item.contractName}</strong>
                  </div>
                  <p className="text-[11px] text-muted-foreground line-clamp-2">{item.rationale}</p>
                </button>
              );
            })}
          </div>
        )}
      </section>

      <div className="grid gap-4 lg:grid-cols-12">
        <div className="rounded-2xl border border-border bg-surface/60 p-4 lg:col-span-5">
          <div className="mb-2 text-xs font-semibold">
            TradingView Live Technical Rating · {activeInstrument}
          </div>
          <TVWidget
            key={`global-ta-${activeInstrument}`}
            script="embed-widget-technical-analysis.js"
            height={360}
            config={{
              interval: "5m",
              width: "100%",
              isTransparent: true,
              height: 350,
              symbol: activeCfg.tvSymbol,
              showIntervalTabs: true,
              displayMode: "single",
              locale: "en",
              colorTheme: "dark",
            }}
          />
        </div>
        <div className="rounded-2xl border border-border bg-surface/60 p-4 lg:col-span-7">
          <div className="mb-2 text-xs font-semibold">
            TradingView Global Live Indices Watchlist
          </div>
          <TVWidget
            key="global-quotes-board"
            script="embed-widget-market-quotes.js"
            height={360}
            config={{
              width: "100%",
              height: 350,
              symbolsGroups: [
                {
                  name: "US Indices (Live TradingView)",
                  originalName: "US Indices",
                  symbols: [
                    { name: "FOREXCOM:SPXUSD", displayName: "S&P 500 (SPX)" },
                    { name: "FOREXCOM:NAS100", displayName: "NASDAQ 100 (NDX)" },
                    { name: "FOREXCOM:DJI", displayName: "DOW JONES (DJI)" },
                    { name: "CME_MINI:ES1!", displayName: "E-Mini S&P 500 Futures" },
                    { name: "CME_MINI:NQ1!", displayName: "E-Mini Nasdaq 100 Futures" },
                    { name: "CBOT_MINI:YM1!", displayName: "E-Mini Dow Futures" },
                  ],
                },
              ],
              showSymbolLogo: true,
              isTransparent: true,
              colorTheme: "dark",
              locale: "en",
            }}
          />
        </div>
      </div>
    </div>
  );
}
