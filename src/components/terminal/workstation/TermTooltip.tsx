import { useEffect, useRef, useState } from "react";
import { BookOpen, HelpCircle, X } from "lucide-react";
import { FNO_GLOSSARY, FNO_GLOSSARY_MAP, type GlossaryKey } from "./glossary";

interface TermTooltipProps {
  term: GlossaryKey;
  label?: string;
  className?: string;
}

/**
 * Inline Neo-Brutalist plain-language tooltip for essential F&O terms.
 * Supports keyboard toggle, click toggle, and hover focus while staying mobile-safe.
 */
export function TermTooltip({ term, label, className = "" }: TermTooltipProps) {
  const entry = FNO_GLOSSARY_MAP[term];
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (ev: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(ev.target as Node)) {
        setOpen(false);
      }
    };
    const handleEsc = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleEsc);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleEsc);
    };
  }, [open]);

  if (!entry) return label ? <span className={className}>{label}</span> : null;

  return (
    <span ref={rootRef} className={`relative inline-flex items-center gap-1 ${className}`}>
      {label ? <span>{label}</span> : null}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        aria-label={`What does ${entry.term} mean?`}
        aria-expanded={open}
        title={`${entry.term} — ${entry.shortTitle}`}
        className="inline-flex h-5 w-5 items-center justify-center rounded border border-border bg-muted/70 text-foreground hover:border-primary hover:text-primary transition"
      >
        <HelpCircle className="h-3.5 w-3.5" />
      </button>

      {open && (
        <div
          role="tooltip"
          onClick={(e) => e.stopPropagation()}
          className="absolute left-0 top-full z-50 mt-1.5 w-64 max-w-[calc(100vw-2rem)] rounded-lg border-2 border-border bg-card p-3 text-left text-[13px] leading-snug text-card-foreground shadow-[4px_4px_0px_0px_var(--nb-shadow)]"
        >
          <div className="flex items-start justify-between gap-2 border-b border-border pb-1.5">
            <div>
              <span className="font-mono text-xs font-bold text-primary">{entry.term}</span>
              <div className="text-[13px] font-semibold text-foreground">{entry.shortTitle}</div>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close explanation"
              className="rounded p-0.5 text-muted-foreground hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <p className="mt-2 text-[13px] text-foreground/95">{entry.plainMeaning}</p>
          <p className="mt-1.5 rounded border border-border bg-muted/40 px-2 py-1 text-[12px] text-muted-foreground">
            <strong className="text-foreground">How to read:</strong> {entry.howToRead}
          </p>
        </div>
      )}
    </span>
  );
}

interface GlossaryDrawerProps {
  open: boolean;
  onClose: () => void;
}

/**
 * Plain-English F&O Glossary modal so every key term (ATM, OI, PCR, IV,
 * Delta, Theta, VWAP, Supertrend, Confluence) is explained clearly.
 */
export function GlossaryDrawer({ open, onClose }: GlossaryDrawerProps) {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="fno-glossary-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-3xl max-h-[85vh] overflow-hidden rounded-xl border-2 border-border bg-card text-card-foreground shadow-[6px_6px_0px_0px_var(--nb-shadow)] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b-2 border-border bg-surface px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <BookOpen className="h-5 w-5 text-primary" />
            <div>
              <h2 id="fno-glossary-title" className="text-base font-bold text-foreground">
                F&amp;O Plain-Language Glossary
              </h2>
              <p className="text-[13px] text-muted-foreground">
                Clear meanings for every term shown in InvestIQ F&amp;O LIVE
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close glossary"
            className="nb-btn rounded-lg border-2 border-border bg-card px-2.5 py-1.5 text-[13px] font-semibold text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="overflow-y-auto p-5 grid gap-3 sm:grid-cols-2">
          {FNO_GLOSSARY.map((item) => (
            <div
              key={item.key}
              className="rounded-lg border-2 border-border bg-background/70 p-3.5 space-y-1.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="rounded border border-primary/40 bg-primary/10 px-2 py-0.5 font-mono text-xs font-bold text-primary">
                  {item.term}
                </span>
                <span className="text-[13px] font-semibold text-foreground text-right">
                  {item.shortTitle}
                </span>
              </div>
              <p className="text-[13px] leading-relaxed text-foreground/95">{item.plainMeaning}</p>
              <p className="text-[13px] leading-snug text-muted-foreground border-t border-border/70 pt-1.5">
                <strong className="text-foreground">Tip:</strong> {item.howToRead}
              </p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
