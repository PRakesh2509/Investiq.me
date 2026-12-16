import { NSE_TABS } from "./constants";

/**
 * Indian F&O instrument selector strip.
 * Keeps strictly Indian NSE/BSE F&O contracts (NIFTY 50, BANK NIFTY, FIN NIFTY,
 * SENSEX, MIDCAP NIFTY) and removes global US indices from F&O LIVE.
 */
export function InstrumentTabs({
  instrument,
  setInstrument,
}: {
  instrument: string;
  setInstrument: (v: string) => void;
}) {
  return (
    <div
      role="tablist"
      aria-label="Indian F&O Instruments"
      className="nb-card flex flex-wrap items-center justify-between gap-3 rounded-xl border-2 border-border bg-card px-4 py-2.5 text-[13px]"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-xs font-bold uppercase tracking-wider text-muted-foreground">
          Indian F&amp;O:
        </span>
        {NSE_TABS.map((t) => {
          const active = instrument === t;
          return (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setInstrument(t)}
              className={`nb-btn rounded-lg border-2 px-3 py-1 font-mono text-[13px] font-bold transition ${
                active
                  ? "border-primary bg-primary text-primary-foreground shadow-[2px_2px_0px_0px_var(--nb-shadow)]"
                  : "border-border bg-background/60 text-foreground hover:border-primary/60 hover:bg-muted/60"
              }`}
            >
              {t}
            </button>
          );
        })}
      </div>

      <span className="font-mono text-xs font-semibold text-muted-foreground">
        NSE · BSE Derivatives · IST
      </span>
    </div>
  );
}
