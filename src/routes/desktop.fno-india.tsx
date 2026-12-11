import { useEffect, useState } from "react";
import FnoIndiaTV, { type FnoIndiaInstrumentKey } from "@/components/tradingview/FnoIndiaTV";
import FnoView from "@/components/FnoView";
import { LiveGeekViewPanel } from "@/components/option-chain/LiveGeekViewPanel";

export default function FnoIndiaPage() {
  const [activeInstrument, setActiveInstrument] = useState<FnoIndiaInstrumentKey>("NIFTY");

  useEffect(() => {
    document.title = "InvestIQ · Indian F&O Signals & Geeks View";
  }, []);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-3xl font-semibold">F&amp;O · India (Chart + Geeks View)</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Synchronized TradingView F&amp;O charts, proprietary Geeks View analysis, and combined best
          setups · Educational, not advice
        </p>
      </div>

      <FnoIndiaTV selectedKey={activeInstrument} onSelectKey={setActiveInstrument} />

      <LiveGeekViewPanel underlyingLabel={activeInstrument} optionFilter="ALL" strikeWindow={10} />

      <FnoView
        market="india"
        title="Combined F&O Live + Geeks Signals · India"
        currency="INR"
        focusSymbol={activeInstrument}
      />
    </div>
  );
}
