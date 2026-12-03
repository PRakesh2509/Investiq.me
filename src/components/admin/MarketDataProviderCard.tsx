import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Activity, AlertCircle, Check, Play, Radio, ShieldCheck, Trash2 } from "lucide-react";

type ProviderKind = "groww" | "upstox" | "custom_rest" | "none";

interface MarketDataStatusResp {
  provider: ProviderKind;
  providerLabel: string;
  connected: boolean;
  configured: boolean;
  status: "CONNECTED" | "DISCONNECTED";
  maskedCredential: string | null;
  baseUrl: string | null;
  validatedAt: string | null;
  lastError: string | null;
}

export function MarketDataProviderCard() {
  const [provider, setProvider] = useState<ProviderKind>("upstox");
  const [accessToken, setAccessToken] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [status, setStatus] = useState<MarketDataStatusResp | null>(null);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    try {
      const res = await fetch("/api/admin/market-data", {
        headers: { Accept: "application/json", "Cache-Control": "no-store" },
      });
      if (!res.ok) return;
      const d = (await res.json()) as MarketDataStatusResp & { ok?: boolean };
      if (d.ok) {
        setStatus(d);
        if (d.provider && d.provider !== "none") setProvider(d.provider);
        if (d.baseUrl) setBaseUrl(d.baseUrl);
      }
    } catch {
      /* ignore */
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const callAction = async (action: "test" | "save" | "clear") => {
    setBusy(true);
    try {
      const res = await fetch("/api/admin/market-data", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          provider: action === "clear" ? "none" : provider,
          accessToken: accessToken.trim() || undefined,
          baseUrl: baseUrl.trim() || undefined,
          apiKey: apiKey.trim() || undefined,
        }),
      });
      const d = (await res.json()) as MarketDataStatusResp & {
        ok?: boolean;
        error?: string;
        message?: string;
      };
      if (!res.ok || !d.ok) {
        toast.error(d.error || "Market Data Provider check failed.");
        return;
      }
      toast.success(d.message || "Market Data Provider updated.");
      if (action === "save" || action === "clear") {
        if (action === "clear") {
          setAccessToken("");
          setApiKey("");
        }
        await load();
        window.dispatchEvent(new CustomEvent("investiq-market-data-updated"));
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Network error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-2xl border border-border bg-surface/60 p-6 backdrop-blur space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-primary/30 bg-primary/10 text-primary shrink-0">
            <Radio className="h-5 w-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h4 className="font-display text-base font-semibold">
                Alternative Authorized Market Data Provider (Optional Secondary Feed)
              </h4>
              <span
                className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase ${
                  status?.connected
                    ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-400"
                    : "border-rose-500/40 bg-rose-500/10 text-rose-300"
                }`}
              >
                {status?.connected ? `CONNECTED (${status.providerLabel})` : "DISCONNECTED"}
              </span>
            </div>
            <p className="mt-1 text-xs text-muted-foreground max-w-2xl">
              Groww Market Data API is the default primary provider above. Optionally override with
              Upstox v2 or an authorized HTTPS / local relay feed for quotes, option chains, and
              historical bars.
            </p>
          </div>
        </div>
      </div>

      <div className="grid gap-3 md:grid-cols-3 text-xs">
        <div>
          <label className="block font-medium text-muted-foreground mb-1">Provider Source</label>
          <select
            value={provider}
            onChange={(e) => setProvider(e.target.value as ProviderKind)}
            className="w-full rounded-xl border border-border bg-background px-3 py-2 text-xs text-foreground focus:border-primary focus:outline-none"
          >
            <option value="groww">Groww Market Data API (Primary Default)</option>
            <option value="upstox">Upstox v2 (Alternative Option Chain, Quotes &amp; Candles)</option>
            <option value="custom_rest">Authorized External Market Data Relay (HTTPS / Local)</option>
          </select>
        </div>

        {provider === "groww" && (
          <div className="md:col-span-2 flex items-center rounded-xl border border-border bg-background/50 px-3 py-2 text-xs text-muted-foreground">
            Routes directly through the backend Groww Market Data Connection configured above
            (quotes, historical candles, expiries &amp; option chain; personal endpoints excluded).
          </div>
        )}

        {provider === "upstox" && (
          <div className="md:col-span-2">
            <label className="block font-medium text-muted-foreground mb-1">
              Upstox v2 Access Token {status?.provider === "upstox" && status?.maskedCredential ? `(${status.maskedCredential})` : ""}
            </label>
            <input
              type="password"
              value={accessToken}
              onChange={(e) => setAccessToken(e.target.value)}
              placeholder="Paste authorized UPSTOX_ACCESS_TOKEN (verified via /v2/user/profile)"
              className="w-full rounded-xl border border-border bg-background px-3 py-2 text-xs text-foreground focus:border-primary focus:outline-none"
            />
          </div>
        )}

        {provider === "custom_rest" && (
          <>
            <div>
              <label className="block font-medium text-muted-foreground mb-1">
                Authorized Relay Base URL
              </label>
              <input
                type="url"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="https://feed.yourdomain.com"
                className="w-full rounded-xl border border-border bg-background px-3 py-2 text-xs text-foreground focus:border-primary focus:outline-none"
              />
            </div>
            <div>
              <label className="block font-medium text-muted-foreground mb-1">
                Relay API Key / Bearer Token (optional)
              </label>
              <input
                type="password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="Bearer / x-api-key"
                className="w-full rounded-xl border border-border bg-background px-3 py-2 text-xs text-foreground focus:border-primary focus:outline-none"
              />
            </div>
          </>
        )}


      </div>

      {status?.lastError && !status.connected && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-xs text-amber-200 flex items-start gap-2">
          <AlertCircle className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" />
          <span>{status.lastError}</span>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-border/40">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => callAction("test")}
            className="inline-flex items-center gap-1.5 rounded-xl border border-primary/40 bg-primary/10 px-3.5 py-2 text-xs font-semibold text-primary hover:bg-primary/20 disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" />
            Test Market Data Provider
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => callAction("save")}
            className="inline-flex items-center gap-1.5 rounded-xl bg-primary px-3.5 py-2 text-xs font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            Save &amp; Activate Provider
          </button>
          {status?.configured && (
            <button
              type="button"
              disabled={busy}
              onClick={() => callAction("clear")}
              className="inline-flex items-center gap-1.5 rounded-xl border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs font-semibold text-destructive hover:bg-destructive/20 disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Disconnect Provider
            </button>
          )}
        </div>
        <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
          {status?.validatedAt ? (
            <span className="inline-flex items-center gap-1 text-emerald-400">
              <Check className="h-3 w-3" /> Verified {new Date(status.validatedAt).toLocaleTimeString()}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1">
              <Activity className="h-3 w-3" /> Quant Engine &amp; Greeks Engine consume this feed
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
