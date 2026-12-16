import { Link, Outlet, useLocation, useNavigate } from "react-router";
import {
  BarChart3,
  LayoutDashboard,
  LineChart,
  Bell,
  Search,
  CalendarClock,
  Wallet,
  CandlestickChart,
  PanelLeftClose,
  PanelLeftOpen,
  Calculator,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useAdmin } from "@/context/AdminContext";
import { NIFTY_UNIVERSE } from "@/lib/nifty-universe";
import { toast } from "sonner";
import AvgPriceCalculator from "@/components/AvgPriceCalculator";
import { ThemeToggle } from "@/components/ThemeToggle";
import { FnoTransitionOverlay } from "@/components/fno/FnoTransitionOverlay";
import { getIndianSessionClockIst } from "@/components/terminal/workstation/unifiedSignal";
const logoAsset = { url: "/investiq-logo.png" };

const nav = [
  { to: "/desktop", label: "Home", icon: LayoutDashboard, exact: true },
  { to: "/desktop/charts", label: "Stocks", icon: LineChart },
  { to: "/desktop/terminal", label: "F&O LIVE", icon: CandlestickChart },
  { to: "/desktop/option-chain", label: "Greeks View", icon: BarChart3 },
  { to: "/desktop/funds", label: "Mutual Funds", icon: Wallet },
  { to: "/desktop/ipos", label: "IPO Tracker", icon: CalendarClock },
];

function resolveSearch(input: string): string | null {
  const q = input.trim().toUpperCase();
  if (!q) return null;
  const direct = NIFTY_UNIVERSE.find((s) => s.symbol === q);
  if (direct) return direct.symbol;
  const byName = NIFTY_UNIVERSE.find((s) => s.name.toUpperCase() === q);
  if (byName) return byName.symbol;
  const loose = NIFTY_UNIVERSE.find(
    (s) => s.name.toUpperCase().includes(q) || s.symbol.includes(q),
  );
  if (loose) return loose.symbol;
  // Fallback: clean raw input symbol
  return q.replace(/\.NS$/, "").replace(/[^A-Z0-9&-]/g, "") || null;
}

export default function DesktopLayout() {
  const loc = useLocation();
  const navigate = useNavigate();
  const { isAdmin, loginDetailed } = useAdmin();
  const clicks = useRef<number[]>([]);
  const [modal, setModal] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() =>
    typeof window === "undefined" ? true : window.innerWidth >= 768,
  );
  const [calcOpen, setCalcOpen] = useState(false);
  const [showFnoTransition, setShowFnoTransition] = useState(false);
  const [sessionClock, setSessionClock] = useState(() => getIndianSessionClockIst());

  useEffect(() => {
    const id = setInterval(() => setSessionClock(getIndianSessionClockIst()), 30_000);
    return () => clearInterval(id);
  }, []);

  const enterFnoLive = () => {
    if (loc.pathname === "/desktop/terminal") return;
    try {
      const seen = sessionStorage.getItem("investiq_fno_intro_seen");
      if (!seen) {
        sessionStorage.setItem("investiq_fno_intro_seen", "1");
        setShowFnoTransition(true);
        return;
      }
    } catch {
      /* ignore sessionStorage access error */
    }
    navigate("/desktop/terminal");
  };
  const [u, setU] = useState("");
  const [p, setP] = useState("");
  const [signingIn, setSigningIn] = useState(false);
  const [query, setQuery] = useState("");
  const suggestions = useMemo(() => {
    const q = query.trim().toUpperCase();
    if (!q) return [];
    return NIFTY_UNIVERSE.filter(
      (s) => s.symbol.includes(q) || s.name.toUpperCase().includes(q),
    ).slice(0, 8);
  }, [query]);
  const [showSuggest, setShowSuggest] = useState(false);

  const runSearch = (raw: string) => {
    const sym = resolveSearch(raw);
    if (!sym) {
      toast.error("Enter a stock name or NSE ticker");
      return;
    }
    setQuery("");
    setShowSuggest(false);
    navigate(`/desktop/charts?symbol=${encodeURIComponent(sym)}`);
  };

  const handleFooterClick = () => {
    const now = Date.now();
    clicks.current = [...clicks.current.filter((t) => now - t < 800), now];
    if (clicks.current.length >= 3) {
      clicks.current = [];
      if (isAdmin) navigate("/desktop/admin");
      else setModal(true);
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (signingIn) return;
    setSigningIn(true);
    try {
      const result = await loginDetailed(u, p);
      if (result.ok) {
        toast.success("Admin authenticated");
        setModal(false);
        setU("");
        setP("");
        navigate("/desktop/admin");
      } else if (result.status === 401) {
        setP("");
        toast.error("Invalid credentials");
      } else if (result.status === 429) {
        toast.error("Too many sign-in attempts — please wait a few minutes and try again");
      } else if (result.status === 503) {
        toast.error("Admin sign-in is not configured on the server");
      } else if (result.status === 0) {
        toast.error(`Network error: ${result.error}`);
      } else {
        toast.error(result.error || "Sign-in failed");
      }
    } finally {
      setSigningIn(false);
    }
  };

  return (
    <div className="min-h-screen nb-grid-bg text-foreground overflow-x-clip">
      {/* Top header */}
      <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-2 sm:gap-3 border-b-2 border-[var(--nb-border)] bg-background/95 px-3 sm:px-6 backdrop-blur">
        <button
          onClick={() => setSidebarOpen((v) => !v)}
          aria-label={sidebarOpen ? "Collapse sidebar" : "Expand sidebar"}
          title={sidebarOpen ? "Collapse sidebar" : "Expand sidebar"}
          className="nb-btn grid h-9 w-9 shrink-0 place-items-center text-foreground"
        >
          {sidebarOpen ? (
            <PanelLeftClose className="h-4 w-4" />
          ) : (
            <PanelLeftOpen className="h-4 w-4" />
          )}
        </button>
        <Link
          to="/"
          className="flex items-center gap-2 sm:gap-3 transition hover:opacity-80 shrink-0"
          title="Back to home"
        >
          <img
            src={logoAsset.url}
            alt="InvestIQ logo"
            className="h-8 w-8 sm:h-9 sm:w-9 rounded-lg object-contain"
          />

          <span className="font-display text-base sm:text-lg font-bold tracking-tight">
            <span>InvestIQ</span>
            <span
              onClick={(e) => {
                e.preventDefault();
                enterFnoLive();
              }}
              className="ml-2 hidden sm:inline-flex rounded border-2 border-[var(--nb-border)] bg-surface px-2 py-0.5 text-[11px] font-mono uppercase tracking-wider text-foreground cursor-pointer hover:bg-accent"
            >
              F&amp;O LIVE
            </span>
          </span>
        </Link>
        <div className="hidden md:flex flex-1 items-center justify-center px-4 lg:px-8">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              runSearch(query);
            }}
            className="relative w-full max-w-md"
          >
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <input
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setShowSuggest(true);
              }}
              onFocus={() => setShowSuggest(true)}
              onBlur={() => setTimeout(() => setShowSuggest(false), 150)}
              placeholder="Search stocks (e.g. INFY, Reliance, TCS)"
              className="h-10 w-full rounded-lg border border-border bg-surface/60 pl-10 pr-3 text-sm outline-none placeholder:text-muted-foreground focus:border-primary"
            />
            {showSuggest && suggestions.length > 0 && (
              <div className="absolute left-0 right-0 top-12 z-40 overflow-hidden rounded-lg border border-border bg-background shadow-elegant">
                {suggestions.map((s) => (
                  <button
                    key={s.symbol}
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      runSearch(s.symbol);
                    }}
                    className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-accent"
                  >
                    <span className="font-medium">{s.symbol}</span>
                    <span className="truncate text-xs text-muted-foreground">
                      {s.name} · {s.sector}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </form>
        </div>
        <div className="flex items-center gap-3">
          <button
            onClick={() => setCalcOpen(true)}
            title="Avg Price Calculator"
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-primary/30 bg-primary/10 px-3 text-xs font-medium text-primary hover:bg-primary/20"
          >
            <Calculator className="h-4 w-4" />
            <span className="hidden sm:inline">Avg Calc</span>
          </button>
          <button className="grid h-9 w-9 place-items-center rounded-lg border border-border bg-surface/60 hover:bg-accent">
            <Bell className="h-4 w-4" />
          </button>
          <ThemeToggle />
          <Link
            to="/"
            className="rounded-lg border border-border bg-surface/60 px-3 py-2 text-xs font-medium hover:bg-accent"
          >
            Exit
          </Link>
        </div>
      </header>

      <div className="flex relative">
        {/* Identical Sidebar Across Every View (Drawer on < md mobile, fixed aside on >= md) */}
        {sidebarOpen && (
          <div
            onClick={() => setSidebarOpen(false)}
            className="fixed inset-0 top-16 z-20 bg-black/50 md:hidden"
            aria-hidden="true"
          />
        )}
        <aside
          className={`fixed md:sticky top-16 left-0 z-20 h-[calc(100vh-4rem)] shrink-0 overflow-y-auto border-r-2 border-[var(--nb-border)] bg-sidebar py-6 transition-all duration-300 ${
            sidebarOpen
              ? "w-[240px] px-4 translate-x-0"
              : "-translate-x-full md:translate-x-0 md:w-[72px] md:px-3"
          }`}
        >
          <nav className="flex flex-col gap-1.5">
            {nav.map((n) => {
              const active = n.exact ? loc.pathname === n.to : loc.pathname.startsWith(n.to);
              const Icon = n.icon;
              return (
                <Link
                  key={n.to}
                  to={n.to}
                  title={n.label}
                  onClick={(e) => {
                    if (typeof window !== "undefined" && window.innerWidth < 768) {
                      setSidebarOpen(false);
                    }
                    if (n.to === "/desktop/terminal" && loc.pathname !== "/desktop/terminal") {
                      e.preventDefault();
                      enterFnoLive();
                    }
                  }}
                  className={`flex items-center gap-3 rounded py-2.5 text-[13px] font-medium transition ${
                    sidebarOpen ? "px-3" : "justify-center px-0"
                  } ${
                    active
                      ? "border-2 border-[var(--nb-border)] bg-primary text-primary-foreground shadow-[2px_2px_0_0_var(--nb-shadow)] font-bold"
                      : "border-2 border-transparent text-muted-foreground hover:bg-accent hover:text-foreground"
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  {sidebarOpen && <span className="truncate">{n.label}</span>}
                </Link>
              );
            })}
            {isAdmin && (
              <Link
                to="/desktop/admin"
                title="Admin Panel"
                className={`mt-2 flex items-center gap-3 rounded py-2.5 text-[13px] font-medium transition ${
                  sidebarOpen ? "px-3" : "justify-center px-0"
                } ${
                  loc.pathname.startsWith("/desktop/admin")
                    ? "border-2 border-[var(--nb-border)] bg-primary text-primary-foreground font-bold"
                    : "border-2 border-transparent text-muted-foreground hover:bg-accent hover:text-foreground"
                }`}
              >
                <BarChart3 className="h-4 w-4 shrink-0" />
                {sidebarOpen && <span className="truncate">Admin Panel</span>}
              </Link>
            )}
          </nav>
          {sidebarOpen && (
            <div className="mt-8 nb-card p-3.5 text-[13px] text-muted-foreground">
              <p className="mb-1 font-bold text-foreground">Market status</p>
              <p
                className={
                  sessionClock.isOpen ? "text-success font-semibold" : "text-warning font-semibold"
                }
              >
                NSE / BSE — {sessionClock.statusLabel}
              </p>
              <p className="mt-1.5 text-xs">Session ends 3:30 PM IST</p>
              <p className="mt-1 text-xs">Alerts: 9:15 AM – 3:30 PM IST</p>
            </div>
          )}
        </aside>

        {/* Main */}
        <main className="min-w-0 flex-1 px-3 py-4 sm:px-6 sm:py-6 md:px-8 md:py-8">
          <Outlet />
          <div
            onClick={handleFooterClick}
            className="mt-16 cursor-default select-none border-t border-border pt-4"
            title=""
          >
            <div className="iq-ticker text-[11px] text-muted-foreground">
              <div className="iq-ticker-track">
                {Array.from({ length: 2 }).map((_, k) => (
                  <span key={k} className="inline-flex gap-12 whitespace-nowrap">
                    <span>
                      ⚠ Investments are subject to market risk. Read all scheme related documents
                      carefully.
                    </span>
                    <span>InvestIQ is not a SEBI-registered investment advisor.</span>
                    <span>Past performance is not indicative of future returns.</span>
                    <span>© 2026 InvestIQ · For research & educational use only.</span>
                  </span>
                ))}
              </div>
            </div>
          </div>
        </main>
      </div>

      {modal && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/70 p-4 backdrop-blur">
          <form
            onSubmit={submit}
            className="w-full max-w-sm rounded-2xl border border-border bg-background p-6 shadow-elegant"
          >
            <h2 className="font-display text-lg font-semibold">Admin access</h2>
            <p className="mt-1 text-xs text-muted-foreground">Enter your admin credentials</p>
            <label className="mt-4 block text-xs font-medium">Username</label>
            <input
              autoFocus
              value={u}
              onChange={(e) => setU(e.target.value)}
              autoComplete="username"
              disabled={signingIn}
              className="mt-1 h-10 w-full rounded-lg border border-border bg-surface px-3 text-sm outline-none focus:border-primary"
            />
            <label className="mt-3 block text-xs font-medium">Password</label>
            <input
              type="password"
              value={p}
              onChange={(e) => setP(e.target.value)}
              autoComplete="current-password"
              disabled={signingIn}
              className="mt-1 h-10 w-full rounded-lg border border-border bg-surface px-3 text-sm outline-none focus:border-primary"
            />
            <div className="mt-5 flex gap-2">
              <button
                type="button"
                onClick={() => setModal(false)}
                disabled={signingIn}
                className="flex-1 rounded-lg border border-border bg-surface px-4 py-2 text-sm hover:bg-accent disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={signingIn}
                className="flex-1 rounded-lg bg-gradient-primary px-4 py-2 text-sm font-semibold text-primary-foreground shadow-glow disabled:opacity-60"
              >
                {signingIn ? "Signing in…" : "Sign in"}
              </button>
            </div>
          </form>
        </div>
      )}

      <AvgPriceCalculator open={calcOpen} onClose={() => setCalcOpen(false)} />

      {showFnoTransition && (
        <FnoTransitionOverlay
          onComplete={() => {
            setShowFnoTransition(false);
            navigate("/desktop/terminal");
          }}
        />
      )}
    </div>
  );
}
