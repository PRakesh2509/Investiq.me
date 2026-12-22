import { useEffect, useState } from "react";
import FnoIndiaTV, { type FnoIndiaInstrumentKey } from "@/components/tradingview/FnoIndiaTV";
import FnoView from "@/components/FnoView";

export default function FnoIndiaPage() {
  const [activeInstrument, setActiveInstrument] = useState<FnoIndiaInstrumentKey>("NIFTY");

  useEffect(() => {
    document.title = "InvestIQ · Indian F&O Signals";
  }, []);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-3xl font-semibold">
          F&amp;O · India
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Synchronized TradingView F&amp;O charts and research signals · Educational, not advice
        </p>
      </div>

      <FnoIndiaTV selectedKey={activeInstrument} onSelectKey={setActiveInstrument} />

      <FnoView
        market="india"
        title="F&O Live Signals · India"
        currency="INR"
        focusSymbol={activeInstrument}
      />
    </div>
  );
}
