export interface DeterministicQuantBrief {
  available: boolean;
  reason?: string;
  market_posture: string;
  volatility_regime_view: string;
  gamma_positioning_view: string;
  theta_decay_note: string;
  observations: string[];
  risk_warnings: string[];
  methodology: string;
}

/**
 * Deterministic Quantitative Market Intelligence Layer (Phase 9).
 * Synthesizes ONLY validated mathematical metrics (Delta/DEX, GEX, IV vs HV, Skew, Theta,
 * OI/Volume PCR, Futures Basis) into uncertainty-aware research observations.
 * Never predicts direction with certainty or invents prices/Greeks.
 */
export function buildDeterministicQuantBrief(params: {
  spotPrice: number;
  atmIv: number | null;
  hv20: number | null;
  ivSkew: number | null;
  pcrOi: number | null;
  pcrVolume: number | null;
  netGexProxy: number;
  grossOiGex: number;
  gammaFlip: number | null;
  totalNetDex: number;
  atmDailyTheta: number | null;
  futuresBasisPct?: number | null;
}): DeterministicQuantBrief {
  const {
    spotPrice,
    atmIv,
    hv20,
    ivSkew,
    pcrOi,
    pcrVolume,
    netGexProxy,
    grossOiGex,
    gammaFlip,
    totalNetDex,
    atmDailyTheta,
    futuresBasisPct,
  } = params;

  if (!Number.isFinite(spotPrice) || spotPrice <= 0) {
    return {
      available: false,
      reason: "Valid underlying spot price required.",
      market_posture: "UNAVAILABLE",
      volatility_regime_view: "UNAVAILABLE",
      gamma_positioning_view: "UNAVAILABLE",
      theta_decay_note: "",
      observations: [],
      risk_warnings: [],
      methodology: "Deterministic mathematical synthesis.",
    };
  }

  const observations: string[] = [];
  const riskWarnings: string[] = [];

  let volView = "NORMAL_VOLATILITY";
  if (atmIv !== null && hv20 !== null && hv20 > 0) {
    const spread = atmIv - hv20;
    if (atmIv >= 22 || spread >= 4) {
      volView = "ELEVATED_VOLATILITY_EXPANSION";
      observations.push(
        `ATM IV (${atmIv.toFixed(1)}%) trades +${spread.toFixed(1)}pp over 20D realized vol (${hv20.toFixed(1)}%), indicating elevated hedging demand.`,
      );
      riskWarnings.push(
        "Elevated IV increases post-event crush risk for unhedged long option buyers.",
      );
    } else if (atmIv <= 11.5 || spread <= -2.5) {
      volView = "COMPRESSED_VOLATILITY_CONTRACTION";
      observations.push(
        `ATM IV (${atmIv.toFixed(1)}% vs HV-20 ${hv20.toFixed(1)}%) reflects compressed volatility regimes prone to sudden expansion on macro shocks.`,
      );
    } else {
      observations.push(
        `ATM IV (${atmIv.toFixed(1)}%) is broadly aligned with 20D realized volatility (${hv20.toFixed(1)}%).`,
      );
    }
  } else if (atmIv !== null) {
    observations.push(`ATM Implied Volatility stands at ${atmIv.toFixed(1)}%.`);
  }

  if (ivSkew !== null) {
    if (ivSkew >= 2.5) {
      observations.push(
        `Downside put wing IV exceeds OTM calls by +${ivSkew.toFixed(1)}% (elevated tail protection).`,
      );
    } else if (ivSkew <= -2.0) {
      observations.push(
        `Call wing skew dominates puts (${ivSkew.toFixed(1)}%), showing active upside convexity demand.`,
      );
    }
  }

  let gammaView = "POSITIVE_ASSUMED_GAMMA";
  if (netGexProxy < 0) {
    gammaView = "NEGATIVE_ASSUMED_GAMMA_EVENT_RISK";
    observations.push(
      `Assumed signed GEX proxy is negative (${Math.round(netGexProxy).toLocaleString("en-IN")}) within Gross OI GEX of ${Math.round(grossOiGex).toLocaleString("en-IN")}, suggesting potentially wider intraday swings.`,
    );
    if (gammaFlip !== null) {
      observations.push(`Estimated GEX flip sits near strike ${gammaFlip}.`);
    }
  } else {
    observations.push(
      `Assumed signed GEX proxy is positive (+${Math.round(netGexProxy).toLocaleString("en-IN")}, Gross OI GEX ${Math.round(grossOiGex).toLocaleString("en-IN")}), historically damping moderate swings toward heavy OI strikes.`,
    );
  }

  if (pcrOi !== null) {
    if (pcrOi >= 1.25) {
      observations.push(
        `OI PCR (${pcrOi.toFixed(2)}) reflects heavier cumulative put positioning below spot.`,
      );
    } else if (pcrOi <= 0.72) {
      observations.push(
        `OI PCR (${pcrOi.toFixed(2)}) highlights heavier call OI supply above spot.`,
      );
    }
  }

  if (pcrVolume !== null && pcrOi !== null && Math.abs(pcrVolume - pcrOi) >= 0.3) {
    observations.push(
      `Intraday Volume PCR (${pcrVolume.toFixed(2)}) diverges from OI PCR (${pcrOi.toFixed(2)}), indicating active flow rotation.`,
    );
  }

  if (futuresBasisPct !== null && futuresBasisPct !== undefined) {
    observations.push(
      `Near futures basis sits at ${futuresBasisPct >= 0 ? "+" : ""}${futuresBasisPct.toFixed(3)}% vs spot.`,
    );
  }

  const thetaNote =
    atmDailyTheta !== null
      ? `ATM daily Theta burn averages ₹${Math.abs(atmDailyTheta).toFixed(2)}/day per unit (non-linear acceleration inside final DTE).`
      : "ATM daily Theta burn unavailable near expiry boundary.";

  let posture = "RANGE_BOUND_CONDITIONS";
  if (volView === "ELEVATED_VOLATILITY_EXPANSION" && netGexProxy < 0) {
    posture = "HIGH_VOLATILITY_CONDITIONS";
  } else if (totalNetDex > 0 && (pcrOi ?? 1) >= 1.05) {
    posture = "BULLISH_CONDITIONS";
  } else if (totalNetDex < 0 && (pcrOi ?? 1) <= 0.85) {
    posture = "BEARISH_CONDITIONS";
  }

  riskWarnings.push(
    "Research insights only — derived strictly from validated Greeks and public OI without directional guarantees.",
  );

  return {
    available: true,
    market_posture: posture,
    volatility_regime_view: volView,
    gamma_positioning_view: gammaView,
    theta_decay_note: thetaNote,
    observations,
    risk_warnings: riskWarnings,
    methodology:
      "Deterministic synthesis over validated BSM/Black-76 Greeks, Gross vs Assumed GEX, Net DEX, IV vs HV-20, Volume/OI PCR & Futures Basis.",
  };
}
