import { useCallback, useEffect, useState } from "react";

export interface SystemIndicatorsPayload {
  growwMarketDataApi: "CONNECTED" | "DISCONNECTED";
  marketDataProvider: "CONNECTED" | "DISCONNECTED";
  quantEngine: "RUNNING" | "STOPPED";
  greeksEngine: "VALID" | "INVALID INPUTS";
  ipoProvider?: "INDEPENDENT_NSE_BSE";
  groww?: {
    connected?: boolean;
    authStatus?: string;
    marketDataSubscriptionActive?: boolean;
    expiresAtIst?: string | null;
    lastError?: string | null;
  };
  marketData?: {
    provider?: string;
    providerLabel?: string;
    lastError?: string | null;
  };
  greeks?: {
    validContracts?: number;
    invalidContracts?: number;
    errors?: string[];
  };
}

export function SystemConnectionIndicators({
  className = "",
  instrument,
}: {
  className?: string;
  instrument?: string;
}) {
  const [status, setStatus] = useState<SystemIndicatorsPayload | null>(null);

  const load = useCallback(() => {
    const qs = new URLSearchParams();
    if (instrument) {
      qs.set("probeGreeks", "1");
      qs.set("instrument", instrument);
    }
    const q = qs.toString();
    void fetch(`/api/system/status${q ? `?${q}` : ""}`, {
      headers: { "Cache-Control": "no-store" },
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: SystemIndicatorsPayload | null) => {
        if (d) setStatus(d);
      })
      .catch(() => {});
  }, [instrument]);

  useEffect(() => {
    load();
    const onGroww = () => load();
    const onMd = () => load();
    window.addEventListener("investiq-groww-updated", onGroww);
    window.addEventListener("investiq-market-data-updated", onMd);
    return () => {
      window.removeEventListener("investiq-groww-updated", onGroww);
      window.removeEventListener("investiq-market-data-updated", onMd);
    };
  }, [load]);

  const growwOk = status?.growwMarketDataApi === "CONNECTED";
  const growwSubMissing = !growwOk && status?.groww?.authStatus === "SUBSCRIPTION_REQUIRED";
  const growwApprovalNeeded = !growwOk && status?.groww?.authStatus === "APPROVAL_REQUIRED";
  const growwPendingWarn = growwSubMissing || growwApprovalNeeded;
  const growwLabel = !status
    ? "CHECKING"
    : growwOk
      ? "CONNECTED"
      : growwSubMissing
        ? "SUBSCRIPTION REQUIRED"
        : growwApprovalNeeded
          ? "APPROVAL REQUIRED"
          : status.growwMarketDataApi;
  const mdOk = status?.marketDataProvider === "CONNECTED";
  const quantOk = (status?.quantEngine ?? "RUNNING") === "RUNNING";
  const greeksOk = status?.greeksEngine === "VALID";

  const pillCls = (ok: boolean, neutralFallback = false) =>
    ok
      ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-400"
      : neutralFallback
        ? "border-amber-500/40 bg-amber-500/10 text-amber-300"
        : "border-rose-500/40 bg-rose-500/10 text-rose-300";

  const dotCls = (ok: boolean, neutralFallback = false) =>
    ok ? "bg-emerald-400" : neutralFallback ? "bg-amber-400" : "bg-rose-400";

  return (
    <div
      className={`flex flex-wrap items-center gap-2 font-mono text-[10px] tracking-wider ${className}`}
    >
      <span
        title={
          growwOk
            ? `Groww Market Data API active (Expires ${status?.groww?.expiresAtIst ?? "06:00 AM IST"})`
            : status?.groww?.lastError || "Connect Groww Market Data credentials in Admin Panel -> API Keys"
        }
        className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 font-semibold ${pillCls(growwOk, growwPendingWarn)}`}
      >
        <span className={`h-1.5 w-1.5 rounded-full ${dotCls(growwOk, growwPendingWarn)}`} />
        GROWW MARKET DATA API: {growwLabel}
      </span>

      <span
        title={
          status?.marketData?.lastError ||
          `Active Provider: ${status?.marketData?.providerLabel ?? "Groww Market Data API"}`
        }
        className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 font-semibold ${pillCls(mdOk, !mdOk && growwOk)}`}
      >
        <span className={`h-1.5 w-1.5 rounded-full ${dotCls(mdOk, !mdOk && growwOk)}`} />
        MARKET DATA PROVIDER: {status ? status.marketDataProvider : "CHECKING"}
      </span>

      <span
        title="Python FastAPI + TypeScript Quantitative Research Engine"
        className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 font-semibold ${pillCls(quantOk)}`}
      >
        <span className={`h-1.5 w-1.5 rounded-full ${dotCls(quantOk)}`} />
        QUANT ENGINE: {status ? status.quantEngine : "RUNNING"}
      </span>

      <span
        title={
          status?.greeks?.errors?.length
            ? status.greeks.errors.join(" · ")
            : "Independent Generalized BSM / Black-76 IV & Greeks Solver"
        }
        className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 font-semibold ${pillCls(greeksOk, !mdOk)}`}
      >
        <span className={`h-1.5 w-1.5 rounded-full ${dotCls(greeksOk, !mdOk)}`} />
        GREEKS ENGINE: {status ? status.greeksEngine : "INVALID INPUTS"}
      </span>
    </div>
  );
}
