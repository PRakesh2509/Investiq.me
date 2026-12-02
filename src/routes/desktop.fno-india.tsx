import { useEffect } from "react";
import FnoIndiaTV from "@/components/tradingview/FnoIndiaTV";
import FnoView from "@/components/FnoView";

export default function FnoIndiaPage() {
  useEffect(() => {
    document.title = "InvestIQ · Indian F&O Signals on TradingView";
  }, []);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-3xl font-semibold">F&amp;O · India</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          TradingView live charts and technical signal gauges for Indian index F&amp;O ·
          Educational, not advice
        </p>
      </div>

      <FnoIndiaTV />

      <FnoView market="india" title="Confluence signals · India" currency="INR" />
    </div>
  );
}
