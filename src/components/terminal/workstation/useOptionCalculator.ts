import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { InstrumentConfig, WorkstationData } from "./types";
import type { UnifiedFnoSignalState } from "./unifiedSignal";

/**
 * Option risk calculator state derived directly from the shared UnifiedFnoSignalState.
 * Never fabricates fallback premiums when the live feed is unavailable, and ensures
 * recommended lot size strictly fits the stated budget.
 */
export function useOptionCalculator(
  instrument: string,
  data: WorkstationData | null,
  cfg: InstrumentConfig,
  unified?: UnifiedFnoSignalState,
) {
  const [tradingCapital, setTradingCapital] = useState<number>(50000);
  const [riskPct, setRiskPct] = useState<number>(2);
  const [manualLots, setManualLots] = useState<number | null>(null);
  const [customPremium, setCustomPremium] = useState<string>("");
  const [selectedContract, setSelectedContract] = useState<string>("");

  const prevInstrumentRef = useRef<string>(instrument);

  useEffect(() => {
    if (prevInstrumentRef.current !== instrument) {
      prevInstrumentRef.current = instrument;
      setSelectedContract("");
      setCustomPremium("");
      setManualLots(null);
      return;
    }
    if (!unified) return;
    if (unified.entryPrice > 0 && !customPremium) {
      setCustomPremium(unified.entryPrice.toFixed(2));
    }
    if (unified.contractName !== "—" && !selectedContract) {
      setSelectedContract(unified.contractName);
    }
  }, [instrument, unified, selectedContract, customPremium]);

  const liveLtp =
    unified && unified.feedAvailable && unified.entryPrice > 0 ? unified.entryPrice : 0;
  const parsedCustom = customPremium.trim() !== "" ? parseFloat(customPremium) : NaN;
  const premium = Number.isFinite(parsedCustom) && parsedCustom > 0 ? parsedCustom : liveLtp;

  const lotSize = data?.lotSize && data.lotSize > 0 ? data.lotSize : cfg.lotSize;
  const maxRiskBudget = Math.round(tradingCapital * (riskPct / 100));

  // Derive stopLoss & target cleanly from the unified signal (or standard 19% / 35% only on manually inspected strike)
  const isSelectedUnifiedStrike =
    Boolean(unified?.contractName && unified.contractName !== "—") &&
    (selectedContract === "" || selectedContract === unified?.contractName);
  const stopLoss =
    isSelectedUnifiedStrike && unified && unified.stopLoss > 0
      ? unified.stopLoss
      : premium > 0
        ? +(premium * 0.81).toFixed(2)
        : 0;
  const target =
    isSelectedUnifiedStrike && unified && unified.target > 0
      ? unified.target
      : premium > 0
        ? +(premium * 1.35).toFixed(2)
        : 0;

  const riskPerUnit = premium > 0 && stopLoss > 0 && premium > stopLoss ? premium - stopLoss : 0;
  const rewardPerUnit = target > premium && premium > 0 ? target - premium : 0;

  const costPerLot = premium > 0 ? Math.round(premium * lotSize) : 0;
  const riskPerLot = riskPerUnit > 0 ? Math.round(riskPerUnit * lotSize) : 0;

  // Recommended lots MUST strictly fit inside BOTH maxRiskBudget AND tradingCapital
  const affordableByCapital = costPerLot > 0 ? Math.floor(tradingCapital / costPerLot) : 0;
  const affordableByRisk = riskPerLot > 0 ? Math.floor(maxRiskBudget / riskPerLot) : 0;
  const recommendedLots = Math.max(0, Math.min(affordableByCapital, affordableByRisk));
  const budgetInsufficientForOneLot = premium > 0 && recommendedLots === 0;

  const activeLots = manualLots !== null ? manualLots : recommendedLots;
  const totalQty = activeLots * lotSize;
  const capitalInvested = Math.round(totalQty * premium);
  const maxLoss = Math.round(totalQty * riskPerUnit);
  const targetProfit = Math.round(totalQty * rewardPerUnit);
  const lossPct = tradingCapital > 0 ? ((maxLoss / tradingCapital) * 100).toFixed(1) : "0.0";

  const handleSelectStrike = (strike: number, type: "CE" | "PE", ltp: number) => {
    const clean = instrument.replace(/[^A-Z0-9]/g, "");
    const contract = `${clean} ${strike} ${type}`;
    setSelectedContract(contract);
    setCustomPremium(ltp > 0 ? ltp.toFixed(2) : "");
    toast.success(`Selected ${contract} @ ₹${ltp.toFixed(2)} for Risk Calculator`);
  };

  return {
    tradingCapital,
    setTradingCapital,
    riskPct,
    setRiskPct,
    manualLots: activeLots,
    setManualLots: (lots: number) => setManualLots(Math.max(0, lots)),
    resetToRecommended: () => setManualLots(null),
    recommendedLots,
    budgetInsufficientForOneLot,
    costPerLot,
    riskPerLot,
    customPremium,
    setCustomPremium,
    selectedContract:
      selectedContract ||
      (unified?.contractName && unified.contractName !== "—"
        ? unified.contractName
        : "No active strike"),
    premium,
    stopLoss,
    target,
    lotSize,
    totalQty,
    capitalInvested,
    maxLoss,
    targetProfit,
    lossPct,
    tp2Profit: targetProfit,
    maxBudget: maxRiskBudget,
    handleSelectStrike,
  };
}

export type OptionCalculatorState = ReturnType<typeof useOptionCalculator>;
