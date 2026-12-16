export type SkeletonVariant =
  | "verdict"
  | "signal"
  | "chart"
  | "chain"
  | "greeks"
  | "calculator"
  | "news";

interface TerminalSkeletonProps {
  variant?: SkeletonVariant;
}

function Block({ className }: { className: string }) {
  return <div className={`animate-pulse rounded bg-muted/80 ${className}`} />;
}

/**
 * Titanium Neo-Brutalist loading skeletons so F&O LIVE never shows blank white/empty panels.
 */
export function TerminalSkeleton({ variant = "signal" }: TerminalSkeletonProps) {
  if (variant === "verdict") {
    return (
      <div
        aria-busy="true"
        aria-label="Loading verdict bar"
        className="nb-card rounded-xl border-2 border-border bg-card p-4 space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Block className="h-8 w-36" />
            <Block className="h-7 w-24" />
          </div>
          <Block className="h-6 w-52" />
        </div>
        <div className="grid gap-2 sm:grid-cols-3">
          <Block className="h-10 w-full" />
          <Block className="h-10 w-full" />
          <Block className="h-10 w-full" />
        </div>
      </div>
    );
  }

  if (variant === "chart") {
    return (
      <div
        aria-busy="true"
        aria-label="Loading chart panel"
        className="nb-card rounded-xl border-2 border-border bg-card p-4 space-y-3"
      >
        <div className="flex flex-wrap justify-between gap-2">
          <Block className="h-8 w-64" />
          <Block className="h-8 w-56" />
        </div>
        <Block className="h-[340px] w-full" />
        <Block className="h-7 w-full" />
      </div>
    );
  }

  if (variant === "chain") {
    return (
      <div
        aria-busy="true"
        aria-label="Loading option chain"
        className="nb-card rounded-xl border-2 border-border bg-card p-4 space-y-3"
      >
        <div className="flex flex-wrap justify-between gap-2">
          <Block className="h-7 w-48" />
          <Block className="h-7 w-40" />
        </div>
        <div className="space-y-2">
          {Array.from({ length: 7 }).map((_, idx) => (
            <Block key={idx} className="h-9 w-full" />
          ))}
        </div>
      </div>
    );
  }

  if (variant === "greeks") {
    return (
      <div
        aria-busy="true"
        aria-label="Loading Greeks view"
        className="nb-card rounded-xl border-2 border-border bg-card p-4 space-y-4"
      >
        <div className="grid gap-3 grid-cols-2 sm:grid-cols-5">
          {Array.from({ length: 5 }).map((_, idx) => (
            <Block key={idx} className="h-16 w-full" />
          ))}
        </div>
        <div className="grid gap-4 md:grid-cols-2">
          <Block className="h-56 w-full" />
          <Block className="h-56 w-full" />
        </div>
      </div>
    );
  }

  if (variant === "calculator") {
    return (
      <div
        aria-busy="true"
        aria-label="Loading risk calculator"
        className="nb-card rounded-xl border-2 border-border bg-card p-4 space-y-3"
      >
        <Block className="h-7 w-48" />
        <div className="grid gap-3 sm:grid-cols-2">
          <Block className="h-12 w-full" />
          <Block className="h-12 w-full" />
        </div>
        <Block className="h-28 w-full" />
      </div>
    );
  }

  if (variant === "news") {
    return (
      <div
        aria-busy="true"
        aria-label="Loading market news"
        className="nb-card rounded-xl border-2 border-border bg-card p-4 space-y-2.5"
      >
        <Block className="h-6 w-44" />
        {Array.from({ length: 5 }).map((_, idx) => (
          <Block key={idx} className="h-14 w-full" />
        ))}
      </div>
    );
  }

  return (
    <div
      aria-busy="true"
      aria-label="Loading trade signal panel"
      className="nb-card rounded-xl border-2 border-border bg-card p-5 space-y-4"
    >
      <div className="flex flex-wrap justify-between gap-3">
        <Block className="h-8 w-52" />
        <Block className="h-8 w-36" />
      </div>
      <div className="grid gap-3 sm:grid-cols-4">
        <Block className="h-16 w-full" />
        <Block className="h-16 w-full" />
        <Block className="h-16 w-full" />
        <Block className="h-16 w-full" />
      </div>
      <Block className="h-28 w-full" />
    </div>
  );
}
