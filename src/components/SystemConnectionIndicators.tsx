import { useCallback, useEffect, useState } from "react";

export interface SystemIndicatorsPayload {
  upstoxMarketDataApi: "CONNECTED" | "DISCONNECTED";
  growwEtfDataApi?: "CONNECTED" | "DISCONNECTED";
  marketDataProvider: "CONNECTED" | "DISCONNECTED";
  quantEngine: "RUNNING" | "STOPPED";
  greeksEngine: "VALID" | "INVALID INPUTS";
  ipoProvider?: "INDEPENDENT_NSE_BSE";
  upstox?: {
    connected?: boolean;
    authStatus?: string;
    tokenKind?: string;
    expiresAtIst?: string | null;
    lastError?: string | null;
  };
  groww?: {
    connected?: boolean;
    configured?: boolean;
    authStatus?: string;
    expiresAtIst?: string | null;
    maskedToken?: string | null;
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
    const onUpstox = () => load();
    const onGroww = () => load();
    const onMd = () => load();
    window.addEventListener("investiq-upstox-updated", onUpstox);
    window.addEventListener("investiq-groww-updated", onGroww);
    window.addEventListener("investiq-market-data-updated", onMd);
    return () => {
      window.removeEventListener("investiq-upstox-updated", onUpstox);
      window.removeEventListener("investiq-groww-updated", onGroww);
      window.removeEventListener("investiq-market-data-updated", onMd);
    };
  }, [load]);

  const upstoxOk = status?.upstoxMarketDataApi === "CONNECTED";
  const growwOk = status?.growwEtfDataApi === "CONNECTED";
  const growwConfigured = Boolean(status?.groww?.configured);
  const upstoxOauthNeeded = !upstoxOk && status?.upstox?.authStatus === "OAUTH_REQUIRED";
  const upstoxLabel = !status
    ? "CHECKING"
    : upstoxOk
      ? "CONNECTED"
      : upstoxOauthNeeded
        ? "OAUTH / TOKEN REQUIRED"
        : status.upstox?.authStatus === "EXPIRED"
          ? "TOKEN EXPIRED"
          : status.upstoxMarketDataApi;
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
          upstoxOk
            ? `Upstox Market Data API active (Expires ${status?.upstox?.expiresAtIst ?? "03:30 AM IST"})`
            : status?.upstox?.lastError ||
              "Connect Upstox Market Data token or API keys in Admin Panel -> API Keys"
        }
        className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 font-semibold ${pillCls(upstoxOk, upstoxOauthNeeded)}`}
      >
        <span className={`h-1.5 w-1.5 rounded-full ${dotCls(upstoxOk, upstoxOauthNeeded)}`} />
        UPSTOX MARKET DATA API: {upstoxLabel}
      </span>

      <span
        title={
          growwOk
            ? `Groww ETF API active (Expires ${status?.groww?.expiresAtIst ?? "06:00 AM IST"})`
            : status?.groww?.lastError ||
              "Connect Groww Access Token in Admin Panel -> API Keys for live ETF quotes, graphs & order book"
        }
        className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 font-semibold ${pillCls(growwOk, growwConfigured && !growwOk)}`}
      >
        <span
          className={`h-1.5 w-1.5 rounded-full ${dotCls(growwOk, growwConfigured && !growwOk)}`}
        />
        GROWW ETF API:{" "}
        {status
          ? growwOk
            ? "CONNECTED"
            : status.groww?.authStatus === "SUBSCRIPTION_REQUIRED"
              ? "FREE TIER (403)"
              : status.groww?.authStatus === "EXPIRED"
                ? "EXPIRED"
                : "DISCONNECTED"
          : "CHECKING"}
      </span>

      <span
        title={
          status?.marketData?.lastError ||
          `Active Provider: ${status?.marketData?.providerLabel ?? "Upstox Market Data API"}`
        }
        className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 font-semibold ${pillCls(mdOk, !mdOk && upstoxOk)}`}
      >
        <span className={`h-1.5 w-1.5 rounded-full ${dotCls(mdOk, !mdOk && upstoxOk)}`} />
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
            ? status.greeks.errors.join(" | ")
            : greeksOk
              ? `Proprietary BSM Greeks verified (${status?.greeks?.validContracts ?? 0} valid contracts)`
              : "Valid market premiums required for independent BSM Greeks"
        }
        className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 font-semibold ${pillCls(greeksOk, status?.greeksEngine === "INVALID INPUTS")}`}
      >
        <span
          className={`h-1.5 w-1.5 rounded-full ${dotCls(greeksOk, status?.greeksEngine === "INVALID INPUTS")}`}
        />
        GREEKS ENGINE: {status ? status.greeksEngine : "VALIDATING"}
      </span>
    </div>
  );
}
