import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Link, Navigate, useParams } from "react-router";
import {
  ArrowDown,
  ArrowDownRight,
  ArrowUp,
  ArrowUpDown,
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  Search,
  ShieldAlert,
  TrendingUp,
} from "lucide-react";
import type { EtfListSnapshot, EtfListing } from "@/lib/etfs";

type SortColumn =
  | "name"
  | "symbol"
  | "isin"
  | "exchange"
  | "lastPrice"
  | "dayChangePct"
  | "dataAvailableFrom";

type SortDirection = "asc" | "desc";

const PAGE_SIZE = 50;

async function fetchEtfsList(forceRefresh = false): Promise<EtfListSnapshot> {
  const res = await fetch(`/api/etfs/list${forceRefresh ? "?refresh=1" : ""}`, {
    headers: { Accept: "application/json" },
    cache: "no-store",
  });
  const json = (await res.json().catch(() => null)) as EtfListSnapshot | null;
  if (!json) {
    throw new Error(`ETF service returned HTTP ${res.status}`);
  }
  return json;
}

function fmtInr(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return "—";
  return `₹${v.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function RedirectToEtfDetail() {
  const { isin = "" } = useParams<{ isin: string }>();
  return <Navigate to={`/desktop/etfs/${encodeURIComponent(isin)}`} replace />;
}

export default function EtfsPage() {
  useEffect(() => {
    document.title = "ETFs — InvestIQ";
  }, []);

  const [searchQuery, setSearchQuery] = useState("");
  const [sortCol, setSortCol] = useState<SortColumn>("symbol");
  const [sortDir, setSortDir] = useState<SortDirection>("asc");
  const [page, setPage] = useState(1);
  const [forceNonce, setForceNonce] = useState(0);

  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: ["etfs-list", forceNonce],
    queryFn: () => fetchEtfsList(forceNonce > 0),
    refetchInterval: 60_000,
    staleTime: 30_000,
  });

  const handleSort = (col: SortColumn) => {
    if (sortCol === col) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortCol(col);
      setSortDir(
        col === "lastPrice" || col === "dayChangePct" || col === "dataAvailableFrom"
          ? "desc"
          : "asc",
      );
    }
    setPage(1);
  };

  const filteredAndSorted = useMemo(() => {
    const items = data?.etfs ?? [];
    const q = searchQuery.trim().toLowerCase();
    const filtered = q
      ? items.filter(
          (e) =>
            e.name.toLowerCase().includes(q) ||
            e.symbol.toLowerCase().includes(q) ||
            (e.altSymbol?.toLowerCase().includes(q) ?? false) ||
            e.isin.toLowerCase().includes(q),
        )
      : items;

    const compareString = (a: string | null, b: string | null) => {
      if (!a && !b) return 0;
      if (!a) return 1;
      if (!b) return -1;
      return a.localeCompare(b);
    };

    const compareNumber = (a: number | null, b: number | null) => {
      if (a === null && b === null) return 0;
      if (a === null) return 1;
      if (b === null) return -1;
      return a - b;
    };

    return [...filtered].sort((a, b) => {
      let cmp = 0;
      switch (sortCol) {
        case "name":
          cmp = compareString(a.name, b.name);
          break;
        case "symbol":
          cmp = compareString(a.symbol, b.symbol);
          break;
        case "isin":
          cmp = compareString(a.isin, b.isin);
          break;
        case "exchange":
          cmp = compareString(a.exchangeDisplay, b.exchangeDisplay);
          break;
        case "lastPrice":
          cmp = compareNumber(a.lastPrice, b.lastPrice);
          break;
        case "dayChangePct":
          cmp = compareNumber(a.dayChangePct, b.dayChangePct);
          break;
        case "dataAvailableFrom":
          cmp = compareString(a.dataAvailableFrom, b.dataAvailableFrom);
          break;
      }
      if (cmp === 0) return a.symbol.localeCompare(b.symbol);
      // Keep missing numeric / date values at the bottom regardless of sort direction
      if (
        (sortCol === "lastPrice" && (a.lastPrice === null || b.lastPrice === null)) ||
        (sortCol === "dayChangePct" && (a.dayChangePct === null || b.dayChangePct === null)) ||
        (sortCol === "dataAvailableFrom" &&
          (a.dataAvailableFrom === null || b.dataAvailableFrom === null))
      ) {
        return cmp;
      }
      return sortDir === "asc" ? cmp : -cmp;
    });
  }, [data?.etfs, searchQuery, sortCol, sortDir]);

  const totalPages = Math.max(1, Math.ceil(filteredAndSorted.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageRows = useMemo(() => {
    const start = (safePage - 1) * PAGE_SIZE;
    return filteredAndSorted.slice(start, start + PAGE_SIZE);
  }, [filteredAndSorted, safePage]);

  const SortHeader = ({
    col,
    label,
    align = "left",
  }: {
    col: SortColumn;
    label: string;
    align?: "left" | "right";
  }) => {
    const active = sortCol === col;
    return (
      <th
        className={`px-3 py-3 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground select-none ${
          align === "right" ? "text-right" : "text-left"
        }`}
      >
        <button
          type="button"
          onClick={() => handleSort(col)}
          className={`inline-flex items-center gap-1 hover:text-foreground cursor-pointer ${
            align === "right" ? "flex-row-reverse" : ""
          } ${active ? "text-primary" : ""}`}
        >
          <span>{label}</span>
          {active ? (
            sortDir === "asc" ? (
              <ArrowUp className="h-3 w-3" />
            ) : (
              <ArrowDown className="h-3 w-3" />
            )
          ) : (
            <ArrowUpDown className="h-3 w-3 opacity-45" />
          )}
        </button>
      </th>
    );
  };

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <TrendingUp className="h-5 w-5 text-primary" />
            <h1 className="font-display text-3xl font-semibold">Indian ETFs</h1>
            {data?.status === "OK" && (
              <span className="rounded-full border border-primary/35 bg-primary/10 px-2.5 py-0.5 text-xs font-semibold text-primary tabular-nums">
                {data.totalCount} Listed ETFs (NSE &amp; BSE)
              </span>
            )}
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            All NSE &amp; BSE Exchange-Traded Funds from Upstox Instrument Master, merged by ISIN
            with live quotes and on-demand daily OHLCV history.
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            setForceNonce((n) => n + 1);
            void refetch();
          }}
          disabled={isFetching}
          className="inline-flex h-9 items-center gap-1.5 self-start rounded-lg border border-border bg-surface/60 px-3 text-xs font-medium hover:bg-accent cursor-pointer disabled:opacity-60"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`} />
          Sync Upstox Quotes
        </button>
      </div>

      {/* Loading State */}
      {isLoading && (
        <div className="rounded-2xl border border-border bg-surface/60 p-6 space-y-3">
          <div className="h-5 w-56 animate-pulse rounded bg-muted" />
          <div className="h-64 animate-pulse rounded-xl bg-muted/50" />
        </div>
      )}

      {/* Upstox Token Missing / Rejected State (Fail-Closed) */}
      {!isLoading && (error || data?.status === "UPSTOX_UNAVAILABLE") && (
        <div className="rounded-2xl border border-destructive/40 bg-destructive/10 p-6 space-y-3">
          <div className="flex items-start gap-3">
            <ShieldAlert className="h-5 w-5 shrink-0 text-destructive mt-0.5" />
            <div className="space-y-1.5">
              <h2 className="font-display text-base font-semibold text-destructive">
                Upstox Market Data Unavailable
              </h2>
              <p className="text-sm text-foreground/90">
                {data?.error ??
                  (error as Error)?.message ??
                  "Upstox access token is missing or rejected."}
              </p>
              <p className="text-xs text-muted-foreground">
                No fallback or cached ETF list is shown while Upstox authentication is unavailable.
                Sign in to Admin Panel -&gt; API Keys to connect a valid Upstox Access Token.
              </p>
            </div>
          </div>
          <div>
            <Link
              to="/desktop/admin"
              className="inline-flex items-center gap-1.5 rounded-lg border border-primary/40 bg-primary/10 px-3 py-1.5 text-xs font-semibold text-primary hover:bg-primary/20"
            >
              Open Admin Panel
            </Link>
          </div>
        </div>
      )}

      {/* Main ETF List Table */}
      {!isLoading && data?.status === "OK" && (
        <div className="space-y-4">
          {/* Search & Count Strip */}
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="relative w-full max-w-md">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setPage(1);
                }}
                placeholder="Search by ETF name, symbol, or ISIN (e.g. NIFTYBEES, INF204...)"
                className="h-10 w-full rounded-lg border border-border bg-surface/60 pl-10 pr-3 text-sm outline-none placeholder:text-muted-foreground focus:border-primary"
              />
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
              <span className="tabular-nums">
                Showing{" "}
                <strong className="text-foreground">
                  {filteredAndSorted.length === 0 ? 0 : (safePage - 1) * PAGE_SIZE + 1}–
                  {Math.min(safePage * PAGE_SIZE, filteredAndSorted.length)}
                </strong>{" "}
                of <strong className="text-foreground">{filteredAndSorted.length}</strong>{" "}
                {searchQuery.trim() ? "matching" : "merged ISIN"} ETFs
              </span>
              <span className="hidden sm:inline">·</span>
              <span>Source: Upstox Instrument Master ({data.istDateStr})</span>
            </div>
          </div>

          {/* Table */}
          <div className="overflow-x-auto rounded-2xl border border-border bg-surface/60 shadow-elegant">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-border bg-surface/90">
                <tr>
                  <SortHeader col="name" label="Name" />
                  <SortHeader col="symbol" label="Symbol" />
                  <SortHeader col="isin" label="ISIN" />
                  <SortHeader col="exchange" label="Exchange" />
                  <SortHeader col="lastPrice" label="Last Price" align="right" />
                  <SortHeader col="dayChangePct" label="Day Change %" align="right" />
                  <SortHeader col="dataAvailableFrom" label="Data Available From" align="right" />
                </tr>
              </thead>
              <tbody className="divide-y divide-border/70">
                {pageRows.length === 0 ? (
                  <tr>
                    <td
                      colSpan={7}
                      className="px-4 py-10 text-center text-sm text-muted-foreground"
                    >
                      No ETFs matched "{searchQuery}".
                    </td>
                  </tr>
                ) : (
                  pageRows.map((etf: EtfListing) => {
                    const chg = etf.dayChangePct;
                    const up = chg !== null && chg >= 0;
                    return (
                      <tr key={etf.isin} className="transition-colors hover:bg-accent/55">
                        <td className="px-3 py-3 font-medium">
                          <Link
                            to={`/desktop/etfs/${encodeURIComponent(etf.isin)}`}
                            className="text-foreground hover:text-primary hover:underline"
                          >
                            {etf.name}
                          </Link>
                        </td>
                        <td className="px-3 py-3 font-mono text-xs font-semibold">
                          <Link
                            to={`/desktop/etfs/${encodeURIComponent(etf.isin)}`}
                            className="text-primary hover:underline"
                          >
                            {etf.symbol}
                          </Link>
                          {etf.altSymbol && (
                            <span className="ml-1.5 text-[10px] text-muted-foreground">
                              ({etf.altSymbol})
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-3 font-mono text-xs text-muted-foreground">
                          {etf.isin}
                        </td>
                        <td className="px-3 py-3">
                          <div className="flex flex-wrap gap-1">
                            {etf.exchanges.map((ex) => (
                              <span
                                key={ex}
                                className="rounded-md border border-border bg-background/70 px-1.5 py-0.5 text-[10px] font-semibold text-foreground"
                              >
                                {ex}
                              </span>
                            ))}
                          </div>
                        </td>
                        <td className="px-3 py-3 text-right font-mono tabular-nums font-medium">
                          {fmtInr(etf.lastPrice)}
                        </td>
                        <td className="px-3 py-3 text-right font-mono tabular-nums">
                          {chg === null ? (
                            <span className="text-muted-foreground">—</span>
                          ) : (
                            <span
                              className={`inline-flex items-center justify-end gap-0.5 font-semibold ${
                                up ? "text-success" : "text-destructive"
                              }`}
                            >
                              {up ? (
                                <ArrowUpRight className="h-3.5 w-3.5" />
                              ) : (
                                <ArrowDownRight className="h-3.5 w-3.5" />
                              )}
                              {up ? "+" : ""}
                              {chg.toFixed(2)}%
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-3 text-right font-mono text-xs text-muted-foreground tabular-nums">
                          {etf.dataAvailableFrom ? (
                            <span className="text-foreground">{etf.dataAvailableFrom}</span>
                          ) : (
                            <Link
                              to={`/desktop/etfs/${encodeURIComponent(etf.isin)}`}
                              className="text-primary/80 hover:text-primary hover:underline"
                              title="Daily OHLCV fetched & cached on demand"
                            >
                              Fetch on open
                            </Link>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination Controls */}
          {totalPages > 1 && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface/50 px-4 py-2.5 text-xs">
              <span className="text-muted-foreground tabular-nums">
                Page <strong className="text-foreground">{safePage}</strong> of{" "}
                <strong className="text-foreground">{totalPages}</strong> ({PAGE_SIZE} per page)
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={safePage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="inline-flex items-center gap-1 rounded-lg border border-border bg-background/70 px-2.5 py-1.5 font-medium hover:bg-accent disabled:opacity-45 cursor-pointer"
                >
                  <ChevronLeft className="h-3.5 w-3.5" /> Prev
                </button>
                <button
                  type="button"
                  disabled={safePage >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="inline-flex items-center gap-1 rounded-lg border border-border bg-background/70 px-2.5 py-1.5 font-medium hover:bg-accent disabled:opacity-45 cursor-pointer"
                >
                  Next <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
