import { useEffect } from "react";
import TradingTerminalWorkstation from "@/components/terminal/TradingTerminalWorkstation";

export default function TerminalPage() {
  useEffect(() => {
    document.title = "InvestIQ · F&O LIVE — Institutional F&O & Global Workstation";
  }, []);

  return <TradingTerminalWorkstation />;
}
