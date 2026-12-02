import { useEffect } from "react";
import OptionChain from "@/components/OptionChain";

export default function OptionChainPage() {
  useEffect(() => {
    document.title = "InvestIQ · Live Option Chain — NIFTY, BANKNIFTY & Stock Options";
  }, []);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-3xl font-semibold">Live Option Chain</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Index &amp; stock options with OI, greeks, PCR and max pain — streamed through a secure
          server route.
        </p>
      </div>
      <OptionChain />
    </div>
  );
}
