/**
 * InvestIQ Proprietary Options Pricing & Higher-Order Greeks Engine (Generalized BSM + Black-76).
 *
 * Completely independent mathematical pricing engine built for NSE / BSE derivatives (no third-party
 * Greeks vendor). Supports:
 * - Generalized Black-Scholes-Merton with continuous dividend yield (q) and risk-free rate (r)
 * - Black-76 Futures/Forward option pricing (b = 0 on forward price F = S * exp((r - q) * T))
 * - Configurable 365 calendar-day or 252 NSE trading-session DTE convention
 * - Full 1st-order Greeks (Delta, Gamma, Theta, Vega, Rho)
 * - Full 2nd-order Greeks (Vanna, Charm, Volga/Vomma)
 * - Ridge-regularized weighted quadratic IV smile smoothing in log-moneyness m = ln(K / F)
 */

export type GreeksPricingModel = "BSM_DIVIDEND" | "BLACK_76_FUTURES";
export type DteConvention = 365 | 252;
export type OptionPriceSource = "MID_OR_LTP" | "LTP_ONLY";
export type IvSmoothingMode = "RAW_SOLVED" | "QUADRATIC_SMILE";

export interface ProprietaryGreeksConfig {
  model: GreeksPricingModel;
  riskFreeRate: number; // decimal, e.g. 0.068 for 6.8%
  dividendYield: number; // decimal, e.g. 0.012 for 1.2%
  dteBasis: DteConvention; // 365 calendar or 252 trading sessions
  priceSource: OptionPriceSource;
  ivMode: IvSmoothingMode;
  futuresPrice?: number; // optional futures/forward override for BLACK_76_FUTURES
}

export const DEFAULT_PROPRIETARY_GREEKS_CONFIG: ProprietaryGreeksConfig = {
  model: "BSM_DIVIDEND",
  riskFreeRate: 0.068,
  dividendYield: 0.012,
  dteBasis: 365,
  priceSource: "MID_OR_LTP",
  ivMode: "RAW_SOLVED",
};

export interface GreeksInput {
  spot: number; // Underlying spot price (e.g. 24800)
  strike: number; // Option strike price (e.g. 24800)
  timeToExpiryYears: number; // Time to expiry in years
  volatility: number; // Implied Volatility as a decimal (e.g. 0.15 for 15%)
  riskFreeRate?: number; // Annual risk-free rate as a decimal (default 0.068)
  dividendYield?: number; // Annual dividend yield as a decimal (default 0.012)
  pricingModel?: GreeksPricingModel; // Default "BSM_DIVIDEND"
  futuresPrice?: number; // Explicit futures price for Black-76
  dteBasis?: DteConvention; // 365 (calendar) or 252 (trading)
  type: "CE" | "PE"; // Call or Put
}

export interface GreeksOutput {
  price: number;
  delta: number;
  gamma: number;
  theta: number; // ₹ per day (based on dteBasis)
  vega: number; // ₹ per 1% change in IV
  rho: number; // ₹ per 1% change in rate
  vanna: number; // ∂Delta / ∂(1% IV)
  charm: number; // daily Delta decay (Delta_tomorrow - Delta_today)
  volga: number; // ∂Vega(1%) / ∂(1% IV)
  d1: number;
  d2: number;
  forwardPrice: number;
  intrinsicValue: number;
  timeValue: number;
  model: "Black-Scholes-Merton (European)" | "InvestIQ Black-76 Futures";
  pricingModel: GreeksPricingModel;
  assumptions: {
    riskFreeRate: number;
    dividendYield: number;
    daysToExpiry: number;
    dteBasis: DteConvention;
    forwardPrice: number;
  };
}

// Standard normal cumulative distribution function approximation (Abramowitz & Stegun, accurate to 1e-7)
export function normalCdf(x: number): number {
  if (isNaN(x)) return 0.5;
  if (x > 8) return 1;
  if (x < -8) return 0;

  const a1 = 0.254829592;
  const a2 = -0.284496736;
  const a3 = 1.421413741;
  const a4 = -1.453152027;
  const a5 = 1.061405429;
  const p = 0.3275911;

  const sign = x < 0 ? -1 : 1;
  const absX = Math.abs(x) / Math.SQRT2;

  const t = 1.0 / (1.0 + p * absX);
  const y = 1.0 - ((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t * Math.exp(-absX * absX);

  return 0.5 * (1.0 + sign * y);
}

// Standard normal probability density function (PDF)
export function normalPdf(x: number): number {
  if (isNaN(x)) return 0;
  return Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
}

/**
 * Calculate Generalized Black-Scholes / Black-76 Option Price and 1st + 2nd Order Greeks.
 */
export function calculateGreeks(input: GreeksInput): GreeksOutput {
  const {
    spot,
    strike,
    type,
    riskFreeRate = 0.068,
    dividendYield = 0.012,
    pricingModel = "BSM_DIVIDEND",
    futuresPrice,
    dteBasis = 365,
  } = input;

  const r = riskFreeRate;
  const q = dividendYield;
  const sigma = Math.max(0.001, input.volatility);
  const T = Math.max(0.0001, input.timeToExpiryYears);
  const daysToExpiry = +(T * dteBasis).toFixed(2);

  const theoreticalForward = spot * Math.exp((r - q) * T);
  const effectiveUnderlying =
    pricingModel === "BLACK_76_FUTURES"
      ? futuresPrice && futuresPrice > 0
        ? futuresPrice
        : theoreticalForward
      : spot;
  // Cost of carry b: (r - q) for spot BSM-Dividend; 0 for Black-76 on futures/forward
  const carry = pricingModel === "BLACK_76_FUTURES" ? 0 : r - q;
  const expBMinusRT = pricingModel === "BLACK_76_FUTURES" ? Math.exp(-r * T) : Math.exp(-q * T);
  const expNegRT = Math.exp(-r * T);

  const modelLabel =
    pricingModel === "BLACK_76_FUTURES"
      ? "InvestIQ Black-76 Futures"
      : "Black-Scholes-Merton (European)";

  const intrinsicValue =
    type === "CE"
      ? Math.max(0, effectiveUnderlying - strike)
      : Math.max(0, strike - effectiveUnderlying);

  if (T <= 0.0002) {
    const isCall = type === "CE";
    const delta = isCall
      ? effectiveUnderlying > strike
        ? 1
        : 0
      : effectiveUnderlying < strike
        ? -1
        : 0;
    return {
      price: +intrinsicValue.toFixed(2),
      delta,
      gamma: 0,
      theta: 0,
      vega: 0,
      rho: 0,
      vanna: 0,
      charm: 0,
      volga: 0,
      d1: 0,
      d2: 0,
      forwardPrice: +effectiveUnderlying.toFixed(2),
      intrinsicValue: +intrinsicValue.toFixed(2),
      timeValue: 0,
      model: modelLabel,
      pricingModel,
      assumptions: {
        riskFreeRate: r,
        dividendYield: q,
        daysToExpiry,
        dteBasis,
        forwardPrice: +effectiveUnderlying.toFixed(2),
      },
    };
  }

  const sqrtT = Math.sqrt(T);
  const volSqrtT = sigma * sqrtT;
  const d1 =
    (Math.log(effectiveUnderlying / strike) + (carry + 0.5 * sigma * sigma) * T) / volSqrtT;
  const d2 = d1 - volSqrtT;

  const nd1 = normalCdf(d1);
  const nd2 = normalCdf(d2);
  const nNegD1 = normalCdf(-d1);
  const nNegD2 = normalCdf(-d2);
  const nPrimeD1 = normalPdf(d1);

  let price: number;
  let delta: number;
  let thetaAnnual: number;
  let rhoAnnual: number;
  let charmRawT: number; // ∂Delta / ∂T

  const commonD1T = (2 * carry * T - d2 * volSqrtT) / (2 * T * volSqrtT);

  if (type === "CE") {
    price = effectiveUnderlying * expBMinusRT * nd1 - strike * expNegRT * nd2;
    delta = expBMinusRT * nd1;
    thetaAnnual =
      -(effectiveUnderlying * expBMinusRT * nPrimeD1 * sigma) / (2 * sqrtT) -
      (carry - r) * effectiveUnderlying * expBMinusRT * nd1 -
      r * strike * expNegRT * nd2;
    rhoAnnual = pricingModel === "BLACK_76_FUTURES" ? -T * price : strike * T * expNegRT * nd2;
    charmRawT = (carry - r) * expBMinusRT * nd1 + expBMinusRT * nPrimeD1 * commonD1T;
  } else {
    price = strike * expNegRT * nNegD2 - effectiveUnderlying * expBMinusRT * nNegD1;
    delta = -expBMinusRT * nNegD1;
    thetaAnnual =
      -(effectiveUnderlying * expBMinusRT * nPrimeD1 * sigma) / (2 * sqrtT) +
      (carry - r) * effectiveUnderlying * expBMinusRT * nNegD1 +
      r * strike * expNegRT * nNegD2;
    rhoAnnual = pricingModel === "BLACK_76_FUTURES" ? -T * price : -strike * T * expNegRT * nNegD2;
    charmRawT = -(carry - r) * expBMinusRT * nNegD1 + expBMinusRT * nPrimeD1 * commonD1T;
  }

  const gamma = (expBMinusRT * nPrimeD1) / (effectiveUnderlying * volSqrtT);
  const vegaPerPct = (effectiveUnderlying * expBMinusRT * nPrimeD1 * sqrtT) / 100;
  // 2nd-order Greeks:
  // Vanna per +1% IV move = ∂Δ / ∂σ * 0.01
  const vannaPerPct = (-(expBMinusRT * nPrimeD1 * d2) / sigma) * 0.01;
  // Volga (Vomma) per +1% IV move = ∂Vega(1%) / ∂(1% IV)
  const volgaPerPct = (vegaPerPct * d1 * d2) / (100 * sigma);
  // Daily Charm = -∂Δ / ∂T * (1 / dteBasis) -> expected Δ change over +1 day toward expiry
  const charmPerDay = -charmRawT / dteBasis;

  const discountedIntrinsic =
    type === "CE"
      ? Math.max(0, effectiveUnderlying * expBMinusRT - strike * expNegRT)
      : Math.max(0, strike * expNegRT - effectiveUnderlying * expBMinusRT);
  const safePrice = Math.max(discountedIntrinsic, Math.max(0, price));
  const timeValue = Math.max(0, safePrice - intrinsicValue);

  return {
    price: +safePrice.toFixed(2),
    delta: +delta.toFixed(5),
    gamma: +gamma.toFixed(6),
    theta: +(thetaAnnual / dteBasis).toFixed(4),
    vega: +vegaPerPct.toFixed(4),
    rho: +(rhoAnnual / 100).toFixed(4),
    vanna: +vannaPerPct.toFixed(5),
    charm: +charmPerDay.toFixed(5),
    volga: +volgaPerPct.toFixed(5),
    d1: +d1.toFixed(4),
    d2: +d2.toFixed(4),
    forwardPrice: +effectiveUnderlying.toFixed(2),
    intrinsicValue: +intrinsicValue.toFixed(2),
    timeValue: +timeValue.toFixed(2),
    model: modelLabel,
    pricingModel,
    assumptions: {
      riskFreeRate: r,
      dividendYield: q,
      daysToExpiry,
      dteBasis,
      forwardPrice: +effectiveUnderlying.toFixed(2),
    },
  };
}

/**
 * Solve for Implied Volatility (IV) given market option price using Newton-Raphson + bisection fallback.
 * Returns IV as a percentage (e.g. 15.5 for 15.5%).
 */
export function calculateImpliedVolatility(
  marketPrice: number,
  spot: number,
  strike: number,
  timeToExpiryYears: number,
  type: "CE" | "PE",
  riskFreeRate = 0.068,
  dividendYield = 0.012,
  opts?: {
    pricingModel?: GreeksPricingModel;
    futuresPrice?: number;
    dteBasis?: DteConvention;
  },
): number {
  const pricingModel = opts?.pricingModel ?? "BSM_DIVIDEND";
  const futuresPrice = opts?.futuresPrice;
  const dteBasis = opts?.dteBasis ?? 365;
  const T = Math.max(0, timeToExpiryYears);
  if (marketPrice <= 0 || spot <= 0 || strike <= 0 || T <= 0.0001) {
    return 0;
  }

  const effSpot =
    pricingModel === "BLACK_76_FUTURES"
      ? futuresPrice && futuresPrice > 0
        ? futuresPrice
        : spot * Math.exp((riskFreeRate - dividendYield) * T)
      : spot;
  const expD1 =
    pricingModel === "BLACK_76_FUTURES"
      ? Math.exp(-riskFreeRate * T)
      : Math.exp(-dividendYield * T);
  const expD2 = Math.exp(-riskFreeRate * T);
  const lowerBound =
    type === "CE"
      ? Math.max(0, effSpot * expD1 - strike * expD2)
      : Math.max(0, strike * expD2 - effSpot * expD1);
  if (marketPrice <= lowerBound) {
    return 0;
  }

  let low = 0.01;
  let high = 3.0;
  let sigma = 0.2;

  for (let i = 0; i < 40; i++) {
    const res = calculateGreeks({
      spot,
      strike,
      timeToExpiryYears: T,
      volatility: sigma,
      riskFreeRate,
      dividendYield,
      pricingModel,
      futuresPrice,
      dteBasis,
      type,
    });

    const diff = res.price - marketPrice;
    if (Math.abs(diff) < 0.005) {
      return +(sigma * 100).toFixed(2);
    }

    const vegaUnit = res.vega * 100;
    if (vegaUnit > 0.001) {
      const step = diff / vegaUnit;
      const nextSigma = sigma - step;
      if (nextSigma > low && nextSigma < high) {
        sigma = nextSigma;
        continue;
      }
    }

    if (diff > 0) {
      high = sigma;
    } else {
      low = sigma;
    }
    sigma = (low + high) / 2;
  }

  return +(sigma * 100).toFixed(2);
}

/**
 * Fit a ridge-regularized weighted quadratic IV smile in log-moneyness m = ln(K / F):
 *   IV(m) = a + b*m + c*m^2
 * Smooths noisy OTM strikes using ATM liquidity weights without external vendors.
 */
export function fitQuadraticIvSmile(
  samples: ReadonlyArray<{ strike: number; rawIv: number | null; weight?: number }>,
  forwardPrice: number,
): Map<number, number> {
  const out = new Map<number, number>();
  if (forwardPrice <= 0) return out;

  const valid = samples.filter(
    (s): s is { strike: number; rawIv: number; weight?: number } =>
      s.strike > 0 &&
      s.rawIv !== null &&
      Number.isFinite(s.rawIv) &&
      s.rawIv >= 3 &&
      s.rawIv <= 150,
  );
  if (valid.length < 4) {
    for (const s of valid) out.set(s.strike, +s.rawIv.toFixed(2));
    return out;
  }

  // Build 3x3 weighted normal equations for [1, m, m^2] with slight ridge regularization
  const aMat = [
    [0, 0, 0],
    [0, 1e-4, 0],
    [0, 0, 1e-4],
  ];
  const bVec = [0, 0, 0];

  for (const s of valid) {
    const m = Math.log(s.strike / forwardPrice);
    const w = Math.max(0.1, s.weight ?? 1);
    const phi = [1, m, m * m];
    for (let r = 0; r < 3; r++) {
      bVec[r] += w * phi[r] * s.rawIv;
      for (let c = 0; c < 3; c++) {
        aMat[r][c] += w * phi[r] * phi[c];
      }
    }
  }

  // Solve 3x3 via Gaussian elimination with partial pivoting
  const aug = aMat.map((row, idx) => [...row, bVec[idx]]);
  for (let col = 0; col < 3; col++) {
    let pivot = col;
    for (let row = col + 1; row < 3; row++) {
      if (Math.abs(aug[row][col]) > Math.abs(aug[pivot][col])) pivot = row;
    }
    if (pivot !== col) [aug[col], aug[pivot]] = [aug[pivot], aug[col]];
    const diag = aug[col][col];
    if (Math.abs(diag) < 1e-12) {
      for (const s of valid) out.set(s.strike, +s.rawIv.toFixed(2));
      return out;
    }
    for (let j = col; j < 4; j++) aug[col][j] /= diag;
    for (let row = 0; row < 3; row++) {
      if (row === col) continue;
      const factor = aug[row][col];
      for (let j = col; j < 4; j++) aug[row][j] -= factor * aug[col][j];
    }
  }

  const [c0, c1, c2] = [aug[0][3], aug[1][3], aug[2][3]];
  const minObs = Math.min(...valid.map((v) => v.rawIv));
  const maxObs = Math.max(...valid.map((v) => v.rawIv));

  for (const s of samples) {
    if (s.strike <= 0) continue;
    const m = Math.log(s.strike / forwardPrice);
    const fit = c0 + c1 * m + c2 * m * m;
    const clamped = Math.max(Math.max(3, minObs * 0.8), Math.min(Math.min(150, maxObs * 1.2), fit));
    out.set(s.strike, +clamped.toFixed(2));
  }
  return out;
}

/**
 * Count weekday NSE trading days (scaled by 252 trading sessions/year) when dteBasis === 252,
 * or exact calendar fraction / 365 when dteBasis === 365.
 */
export function calculateTimeToExpiryYears(
  expiryDateStr: string,
  referenceDate = new Date(),
  dteBasis: DteConvention = 365,
): number {
  try {
    const [year, month, day] = expiryDateStr.split("-").map(Number);
    if (!year || !month || !day) return 7 / dteBasis;

    const expiryDate = new Date(Date.UTC(year, month - 1, day, 10, 0, 0)); // 15:30 IST
    const diffMs = expiryDate.getTime() - referenceDate.getTime();
    if (diffMs <= 0) {
      return 0.0001;
    }
    if (dteBasis === 365) {
      return diffMs / (365 * 24 * 3600 * 1000);
    }

    // Trading-day (252) convention: weight weekday (Mon-Fri) intervals in 1h steps
    const stepMs = 3_600_000;
    const steps = Math.min(24 * 120, Math.ceil(diffMs / stepMs));
    let tradingHours = 0;
    for (let i = 0; i < steps; i++) {
      const sampleMs = Math.min(expiryDate.getTime(), referenceDate.getTime() + (i + 0.5) * stepMs);
      const istDay = new Date(sampleMs + 330 * 60_000).getUTCDay();
      if (istDay !== 0 && istDay !== 6) {
        const chunkMs =
          i === steps - 1 ? diffMs - i * stepMs : Math.min(stepMs, diffMs - i * stepMs);
        tradingHours += chunkMs / 3_600_000;
      }
    }
    const tradingDays = Math.max(0.025, tradingHours / 24);
    return Math.max(0.0001, tradingDays / 252);
  } catch {
    return 7 / dteBasis;
  }
}

export interface GreeksInputValidationResult {
  valid: boolean;
  status: "VALID" | "INVALID INPUTS";
  errors: string[];
  warnings: string[];
  resolvedMark: number | null;
}

export interface GreeksChainValidationSummary {
  status: "VALID" | "INVALID INPUTS";
  validContracts: number;
  invalidContracts: number;
  crossedMarkets: number;
  errors: string[];
}

/**
 * Validates BSM option market inputs before IV / Greeks pricing so invalid spot/strike/DTE,
 * negative premiums, crossed bid/ask markets, or no-arbitrage violations are surfaced cleanly.
 */
export function validateGreeksMarketInputs(params: {
  spot: number;
  strike: number;
  timeToExpiryYears: number;
  type: "CE" | "PE";
  ltp?: number | null;
  bid?: number | null;
  ask?: number | null;
  riskFreeRate?: number;
  dividendYield?: number;
}): GreeksInputValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const {
    spot,
    strike,
    timeToExpiryYears,
    type,
    ltp,
    bid,
    ask,
    riskFreeRate = 0.068,
    dividendYield = 0.012,
  } = params;

  if (!Number.isFinite(spot) || spot <= 0) errors.push("Underlying spot price must be positive.");
  if (!Number.isFinite(strike) || strike <= 0) errors.push("Strike price must be positive.");
  if (!Number.isFinite(timeToExpiryYears) || timeToExpiryYears <= 0.00005) {
    errors.push("Time to expiry must be strictly positive.");
  }
  if (!Number.isFinite(riskFreeRate) || riskFreeRate < 0 || riskFreeRate > 0.5) {
    errors.push("Risk-free rate out of valid bounds [0, 50%].");
  }
  if (!Number.isFinite(dividendYield) || dividendYield < 0 || dividendYield > 0.5) {
    errors.push("Dividend yield out of valid bounds [0, 50%].");
  }

  let resolvedMark: number | null = null;
  if (bid != null && ask != null && bid > 0 && ask > 0) {
    if (bid > ask) {
      errors.push("Crossed market detected (bid > ask).");
    } else {
      resolvedMark = (bid + ask) / 2;
      if ((ask - bid) / resolvedMark > 0.2) {
        warnings.push("Wide bid/ask spread (>20%).");
      }
    }
  }
  if (resolvedMark === null && ltp != null && Number.isFinite(ltp) && ltp > 0) {
    resolvedMark = ltp;
  }
  if (resolvedMark === null || resolvedMark <= 0) {
    errors.push("Option premium (LTP or Bid/Ask mid) must be positive.");
  } else if (errors.length === 0) {
    const expQ = Math.exp(-dividendYield * timeToExpiryYears);
    const expR = Math.exp(-riskFreeRate * timeToExpiryYears);
    const lowerBound =
      type === "CE"
        ? Math.max(0, spot * expQ - strike * expR)
        : Math.max(0, strike * expR - spot * expQ);
    const upperBound = type === "CE" ? spot * expQ : strike * expR;
    if (resolvedMark < lowerBound - 0.05) {
      warnings.push("Market premium below European intrinsic lower bound.");
    } else if (resolvedMark > upperBound + 0.05) {
      errors.push("Market premium violates no-arbitrage upper bound.");
    }
  }

  return {
    valid: errors.length === 0,
    status: errors.length === 0 ? "VALID" : "INVALID INPUTS",
    errors,
    warnings,
    resolvedMark,
  };
}

export function summarizeChainGreeksInputs(params: {
  spot: number;
  results: ReadonlyArray<{
    valid: boolean;
    crossed?: boolean;
    errors?: string[];
    solvedIv?: number | null;
  }>;
}): GreeksChainValidationSummary {
  if (!Number.isFinite(params.spot) || params.spot <= 0) {
    return {
      status: "INVALID INPUTS",
      validContracts: 0,
      invalidContracts: params.results.length,
      crossedMarkets: 0,
      errors: ["Underlying spot price is zero or invalid."],
    };
  }
  if (params.results.length === 0) {
    return {
      status: "INVALID INPUTS",
      validContracts: 0,
      invalidContracts: 0,
      crossedMarkets: 0,
      errors: ["No option strikes available for BSM Greeks calculation."],
    };
  }

  const validContracts = params.results.filter(
    (r) => r.valid && (r.solvedIv == null || (r.solvedIv > 0 && r.solvedIv <= 500)),
  ).length;
  const crossedMarkets = params.results.filter((r) => r.crossed).length;
  const invalidContracts = params.results.length - validContracts;
  const errSet = new Set<string>();
  for (const r of params.results) {
    for (const e of r.errors ?? []) errSet.add(e);
  }
  const hasUsable = validContracts > 0 && crossedMarkets === 0;
  if (crossedMarkets > 0) errSet.add(`${crossedMarkets} crossed-market leg(s) detected.`);
  if (validContracts === 0)
    errSet.add("No contracts had valid premiums/inputs for IV convergence.");

  return {
    status: hasUsable ? "VALID" : "INVALID INPUTS",
    validContracts,
    invalidContracts,
    crossedMarkets,
    errors: [...errSet].slice(0, 6),
  };
}

/**
 * Simplified Black-76 daily Theta convention with futures price held constant
 * and discount-rate drift ignored (`r * C = 0` term omitted):
 *   Theta_annual = -D * F * phi(d1) * sigma / (2 * sqrt(T))
 * Returns daily Theta per unit using `dteBasis` (365 calendar or 252 trading).
 */
export function calculateBlack76SimplifiedTheta(params: {
  futuresPrice: number;
  strike: number;
  timeToExpiryYears: number;
  volatility: number;
  riskFreeRate?: number;
  dteBasis?: DteConvention;
}): number {
  const {
    futuresPrice: F,
    strike: K,
    timeToExpiryYears: T,
    volatility: sigma,
    riskFreeRate = 0.068,
    dteBasis = 365,
  } = params;
  if (F <= 0 || K <= 0 || T <= 1e-6 || sigma <= 0) return 0;
  const sqrtT = Math.sqrt(T);
  const d1 = (Math.log(F / K) + 0.5 * sigma * sigma * T) / (sigma * sqrtT);
  const D = Math.exp(-riskFreeRate * T);
  const annual = -(D * F * normalPdf(d1) * sigma) / (2 * sqrtT);
  return +(annual / dteBasis).toFixed(4);
}

export interface LegIvReliabilityEvaluation {
  markPrice: number | null;
  priceSourceUsed: "MIDPOINT" | "LTP" | "NONE";
  spreadPct: number | null;
  ivPct: number | null;
  ivReliable: boolean;
  solverMethod:
    | "NEWTON_RAPHSON_OR_BISECTION"
    | "SKIPPED_INVALID"
    | "SKIPPED_NEAR_EXPIRY"
    | "ARBITRAGE_BOUND_VIOLATION"
    | "NON_CONVERGENT";
  qualityFlags: string[];
}

/**
 * Validates bid/ask depth, crossed markets, spread width, zero/stale LTPs, and solves IV
 * with strict reliability grading rather than treating illiquid quotes as accurate.
 */
export function evaluateLegIvWithReliability(params: {
  spot: number;
  futuresPrice?: number;
  strike: number;
  timeToExpiryYears: number;
  type: "CE" | "PE";
  ltp: number;
  bid?: number | null;
  ask?: number | null;
  volume?: number;
  oi?: number;
  pricingModel?: GreeksPricingModel;
  riskFreeRate?: number;
  dividendYield?: number;
  dteBasis?: DteConvention;
  priceSource?: OptionPriceSource;
}): LegIvReliabilityEvaluation {
  const {
    spot,
    futuresPrice,
    strike,
    timeToExpiryYears,
    type,
    ltp,
    bid,
    ask,
    volume = 0,
    oi = 0,
    pricingModel = "BSM_DIVIDEND",
    riskFreeRate = 0.068,
    dividendYield = 0.012,
    dteBasis = 365,
    priceSource = "MID_OR_LTP",
  } = params;

  const flags: string[] = [];
  if (!Number.isFinite(spot) || spot <= 0 || !Number.isFinite(strike) || strike <= 0) {
    return {
      markPrice: null,
      priceSourceUsed: "NONE",
      spreadPct: null,
      ivPct: null,
      ivReliable: false,
      solverMethod: "SKIPPED_INVALID",
      qualityFlags: ["INVALID_SPOT_OR_STRIKE"],
    };
  }

  const hasValidBid = typeof bid === "number" && Number.isFinite(bid) && bid > 0;
  const hasValidAsk = typeof ask === "number" && Number.isFinite(ask) && ask > 0;
  if (hasValidBid && hasValidAsk && (bid as number) > (ask as number)) {
    return {
      markPrice: null,
      priceSourceUsed: "NONE",
      spreadPct: null,
      ivPct: null,
      ivReliable: false,
      solverMethod: "SKIPPED_INVALID",
      qualityFlags: ["CROSSED_BID_ASK"],
    };
  }

  let spreadPct: number | null = null;
  let markPrice: number | null = null;
  let priceSourceUsed: "MIDPOINT" | "LTP" | "NONE" = "NONE";

  if (hasValidBid && hasValidAsk) {
    const mid = ((bid as number) + (ask as number)) / 2;
    spreadPct = mid > 0 ? +((((ask as number) - (bid as number)) / mid) * 100).toFixed(2) : null;
    if (priceSource !== "LTP_ONLY" && mid > 0) {
      markPrice = +mid.toFixed(2);
      priceSourceUsed = "MIDPOINT";
    }
  }
  if (markPrice === null && Number.isFinite(ltp) && ltp > 0) {
    markPrice = ltp;
    priceSourceUsed = "LTP";
  }

  if (markPrice === null || markPrice <= 0) {
    return {
      markPrice: null,
      priceSourceUsed: "NONE",
      spreadPct,
      ivPct: null,
      ivReliable: false,
      solverMethod: "SKIPPED_INVALID",
      qualityFlags: ["ZERO_OR_MISSING_PRICE"],
    };
  }

  if (timeToExpiryYears <= 0.0001) {
    return {
      markPrice,
      priceSourceUsed,
      spreadPct,
      ivPct: null,
      ivReliable: false,
      solverMethod: "SKIPPED_NEAR_EXPIRY",
      qualityFlags: ["NEAR_EXPIRY_ZERO_T"],
    };
  }

  if (spreadPct !== null && spreadPct > 20) flags.push("ILLIQUID_WIDE_SPREAD");
  if (!hasValidBid && !hasValidAsk && volume <= 0 && oi <= 0) flags.push("NO_DEPTH_ZERO_VOLUME_OI");
  if (volume <= 0) flags.push("ZERO_INTRADAY_VOLUME");

  const r = riskFreeRate;
  const q = dividendYield;
  const effSpot =
    pricingModel === "BLACK_76_FUTURES"
      ? futuresPrice && futuresPrice > 0
        ? futuresPrice
        : spot * Math.exp((r - q) * timeToExpiryYears)
      : spot;
  const expD1 =
    pricingModel === "BLACK_76_FUTURES"
      ? Math.exp(-r * timeToExpiryYears)
      : Math.exp(-q * timeToExpiryYears);
  const expD2 = Math.exp(-r * timeToExpiryYears);
  const lowerBound =
    type === "CE"
      ? Math.max(0, effSpot * expD1 - strike * expD2)
      : Math.max(0, strike * expD2 - effSpot * expD1);
  if (markPrice <= lowerBound + 1e-4) {
    return {
      markPrice,
      priceSourceUsed,
      spreadPct,
      ivPct: null,
      ivReliable: false,
      solverMethod: "ARBITRAGE_BOUND_VIOLATION",
      qualityFlags: [...flags, "BELOW_INTRINSIC_ARB_BOUND"],
    };
  }

  const ivPct = calculateImpliedVolatility(markPrice, spot, strike, timeToExpiryYears, type, r, q, {
    pricingModel,
    futuresPrice,
    dteBasis,
  });

  if (!ivPct || ivPct <= 0 || ivPct > 450) {
    return {
      markPrice,
      priceSourceUsed,
      spreadPct,
      ivPct: null,
      ivReliable: false,
      solverMethod: "NON_CONVERGENT",
      qualityFlags: [...flags, "NON_CONVERGENT"],
    };
  }

  // Verify solved price reproduces market price tightly (divergence catches flat-vega tails)
  const check = calculateGreeks({
    spot,
    futuresPrice,
    strike,
    timeToExpiryYears,
    volatility: ivPct / 100,
    riskFreeRate: r,
    dividendYield: q,
    pricingModel,
    dteBasis,
    type,
  });
  const repricingDiff = Math.abs(check.price - markPrice);
  const convergedTight = repricingDiff <= Math.max(1.5, markPrice * 0.03);
  if (!convergedTight) flags.push("SOLVER_APPROXIMATE_TAIL");

  const isLiquidEnough =
    !flags.includes("ILLIQUID_WIDE_SPREAD") &&
    !flags.includes("NO_DEPTH_ZERO_VOLUME_OI") &&
    convergedTight;

  return {
    markPrice,
    priceSourceUsed,
    spreadPct,
    ivPct,
    ivReliable: isLiquidEnough,
    solverMethod: convergedTight ? "NEWTON_RAPHSON_OR_BISECTION" : "NON_CONVERGENT",
    qualityFlags: flags,
  };
}
