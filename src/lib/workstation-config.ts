import type { FreshnessStatus } from "./provider-utils.ts";
import type { CombinedFnoGreekSummary } from "./fno-greeks-fusion.ts";

export interface OptionStrikeRow {
  strike: number;
  callLtp: number;
  callOi: number;
  callOiChg: number;
  callIv: number;
  callVol: number;
  callType: "ITM" | "OTM" | "ATM";
  callDelta?: number | null;
  callGamma?: number | null;
  callTheta?: number | null;
  callVega?: number | null;
  putLtp: number;
  putOi: number;
  putOiChg: number;
  putIv: number;
  putVol: number;
  putType: "ITM" | "OTM" | "ATM";
  putDelta?: number | null;
  putGamma?: number | null;
  putTheta?: number | null;
  putVega?: number | null;
  isAtm?: boolean;
  isHighestCallOi?: boolean;
  isHighestPutOi?: boolean;
  isHighestCallOiChg?: boolean;
  isHighestPutOiChg?: boolean;
}

export interface ConfluenceSignalItem {
  id: string;
  type: "BUY PE" | "BUY CE" | "SELL CE" | "SELL PE";
  contract: string;
  timeStr: string;
  spot: number;
  entryPrice: number;
  exitPrice?: number;
  rationale: string;
  target: number;
  stop: number;
  status: "TARGET HIT" | "STOP HIT" | "ACTIVE";
  pnlPoints: number;
}

export interface ConfluenceBreakdown {
  structure: boolean;
  momentum: boolean;
  volume: boolean;
  trend: boolean;
  vix: boolean;
  timing: boolean;
  macro: boolean;
  passedCount: number;
  totalCount: number;
}

export type BrokerAuthStatusCode =
  | "NOT_CONNECTED"
  | "CONNECTED"
  | "TOKEN_EXPIRED"
  | "AUTH_REJECTED"
  | "APPROVAL_REQUIRED"
  | "SUBSCRIPTION_INACTIVE"
  | "UNVALIDATED";

export interface UpstoxTokenHealth {
  configured: boolean;
  validUntil: string | null;
  lastRefreshed: string | null;
  isExpired: boolean;
  hoursRemaining: number;
  statusCode?: BrokerAuthStatusCode;
  authError?: string | null;
  tokenPresent?: boolean;
  tokenValidated?: boolean;
  validatedAt?: string | null;
  savedAt?: string | null;
  maskedToken?: string | null;
  feedConnected?: boolean;
  lastTickAt?: string | null;
  lastError?: string | null;
  expiringSoon?: boolean;
  minutesRemaining?: number;
}

export interface TerminalWorkstationData {
  ok: boolean;
  instrument: string;
  name: string;
  tag: string;
  tvSymbol: string;
  spotPrice: number;
  change: number;
  changePct: number;
  open: number;
  high: number;
  low: number;
  volume: number;
  lotSize: number;
  step: number;
  currency: string;
  isMarketOpen: boolean;
  marketSessionText: string;
  timestampIst: string;

  // AI Confluence Setup (A+ Trades)
  direction: "BUY CALL" | "BUY PUT" | "SELL CALL" | "SELL PUT" | "NO TRADE";
  actionText: string;
  grade: string;
  confidenceScore: number;
  rationale: string;
  contractName: string;
  expiryDate: string;
  spotEntry: number;
  recommendedPremium: number;
  tp1: number;
  tp2: number;
  tp3: number;
  stopLoss: number;
  trailingSl: number;
  peakWatermark: number;
  trailingStatus: string;
  confluences: ConfluenceBreakdown;
  combinedGreeksTrade?: CombinedFnoGreekSummary;
  influencingNews: string[];
  disclaimer: string;

  // Live Option Chain
  strikes: OptionStrikeRow[];
  expiries: string[];
  selectedExpiry: string;
  pcr: number;
  maxPain: number;
  callBuildup: string;
  putBuildup: string;

  // Signals History & Strategy Performance
  recentSignals: ConfluenceSignalItem[];
  winRatePct: number | null;
  winRateText: string;
  profitFactor: number | null;
  profitFactorText: string;
  totalSignalsTracked: number;

  // Provenance
  isSimulated: boolean;
  dataSource: string;
  freshnessStatus: FreshnessStatus;
  asOf: number;
  dataQualityNotes?: string[];
  tokenStatus?: UpstoxTokenHealth;
  upstoxStatus?: UpstoxTokenHealth;
}

export interface WorkstationBar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface TerminalBarsResult {
  ok: boolean;
  bars: WorkstationBar[];
  isSimulated: boolean;
  dataSource: string;
  freshnessStatus: FreshnessStatus;
  asOf: number;
  dataQualityNotes?: string[];
}

export interface GlobalTvBoardItem {
  instrument: "S&P 500" | "NASDAQ 100" | "DOW JONES";
  tag: "SPX" | "NDX" | "DJI";
  name: string;
  tvScannerTicker: string;
  tvWidgetSymbol: string;
  price: number;
  change: number;
  changePct: number;
  futuresPrice: number | null;
  futuresChangePct: number | null;
  rsi5m: number | null;
  rsi15m: number | null;
  vwap5m: number | null;
  ema10_5m: number | null;
  ema20_5m: number | null;
  pivotMiddle: number | null;
  pivotR1: number | null;
  pivotS1: number | null;
  tvRatingLabel: "STRONG BUY" | "BUY" | "NEUTRAL" | "SELL" | "STRONG SELL";
  direction: "BUY CALL" | "BUY PUT" | "NO TRADE";
  actionText: string;
  grade: "A+ CONFLUENCE" | "A CONFLUENCE" | "WATCH / WAIT";
  confidenceScore: number;
  contractName: string;
  spotEntry: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  rationale: string;
}

export interface GlobalTvBoardPayload {
  ok: boolean;
  source: "TradingView";
  session: {
    isRegularOpen: boolean;
    isPreMarket: boolean;
    isAfterHours: boolean;
    phase: string;
    etTimeString: string;
    istTimeString: string;
    sessionText: string;
  };
  items: GlobalTvBoardItem[];
  fetchedAtMs: number;
  error?: string;
}

export const WORKSTATION_INSTRUMENTS: Record<
  string,
  {
    name: string;
    tag: string;
    tvSymbol: string;
    lotSize: number;
    step: number;
    currency: string;
    isGlobal?: boolean;
    defaultSpot: number;
  }
> = {
  "NIFTY 50": {
    name: "Nifty 50",
    tag: "NIFTY",
    tvSymbol: "NSE:NIFTY",
    lotSize: 25,
    step: 50,
    currency: "₹",
    defaultSpot: 24650.0,
  },
  "BANK NIFTY": {
    name: "Bank Nifty",
    tag: "BANKNIFTY",
    tvSymbol: "NSE:BANKNIFTY",
    lotSize: 15,
    step: 100,
    currency: "₹",
    defaultSpot: 52400.0,
  },
  "FIN NIFTY": {
    name: "Fin Nifty",
    tag: "FINNIFTY",
    tvSymbol: "NSE:CNXFINANCE",
    lotSize: 25,
    step: 50,
    currency: "₹",
    defaultSpot: 24200.0,
  },
  SENSEX: {
    name: "Sensex",
    tag: "SENSEX",
    tvSymbol: "BSE:SENSEX",
    lotSize: 10,
    step: 100,
    currency: "₹",
    defaultSpot: 80800.0,
  },
  "MIDCAP NIFTY": {
    name: "Midcap Nifty",
    tag: "MIDCPNIFTY",
    tvSymbol: "NSE:MIDCPNIFTY",
    lotSize: 50,
    step: 25,
    currency: "₹",
    defaultSpot: 12850.0,
  },
  "S&P 500": {
    name: "S&P 500",
    tag: "SPX",
    tvSymbol: "FOREXCOM:SPXUSD",
    lotSize: 1,
    step: 10,
    currency: "$",
    isGlobal: true,
    defaultSpot: 5865.0,
  },
  "NASDAQ 100": {
    name: "Nasdaq 100",
    tag: "NDX",
    tvSymbol: "FOREXCOM:NAS100",
    lotSize: 1,
    step: 25,
    currency: "$",
    isGlobal: true,
    defaultSpot: 20450.0,
  },
  "DOW JONES": {
    name: "Dow Jones",
    tag: "DJI",
    tvSymbol: "FOREXCOM:DJI",
    lotSize: 1,
    step: 50,
    currency: "$",
    isGlobal: true,
    defaultSpot: 42800.0,
  },
};

export const INSTRUMENT_PROFILES: Record<
  string,
  {
    baseChange: number;
    baseChangePct: number;
    baseRsi: number;
    baseVwapOffset: number;
    baseTrend: "Bullish" | "Bearish" | "Neutral";
    baseConfidence: number;
    rationale: string;
    winRate: number;
    profitFactor: number;
    signals: number;
  }
> = {
  "NIFTY 50": {
    baseChange: 84.2,
    baseChangePct: 0.35,
    baseRsi: 58.4,
    baseVwapOffset: 0.12,
    baseTrend: "Bullish",
    baseConfidence: 91,
    rationale: "Option chain call writing unwinding · Supertrend bullish · Structural support held",
    winRate: 83.5,
    profitFactor: 2.85,
    signals: 142,
  },
  "BANK NIFTY": {
    baseChange: 142.6,
    baseChangePct: 0.28,
    baseRsi: 62.1,
    baseVwapOffset: 0.18,
    baseTrend: "Bullish",
    baseConfidence: 89,
    rationale:
      "Heavy private banking accumulation · 52k PE OI put floor established · VWAP reclaim",
    winRate: 81.3,
    profitFactor: 2.65,
    signals: 128,
  },
  "FIN NIFTY": {
    baseChange: 45.1,
    baseChangePct: 0.19,
    baseRsi: 54.2,
    baseVwapOffset: 0.08,
    baseTrend: "Bullish",
    baseConfidence: 86,
    rationale: "NBFC support floor holding · VWAP reclaim · Low volatility base breakout",
    winRate: 79.2,
    profitFactor: 2.3,
    signals: 112,
  },
  SENSEX: {
    baseChange: -115.3,
    baseChangePct: -0.15,
    baseRsi: 48.0,
    baseVwapOffset: -0.05,
    baseTrend: "Neutral",
    baseConfidence: 82,
    rationale: "IT and FMCG divergence · Straddle writing at ATM · Sideways distribution",
    winRate: 76.5,
    profitFactor: 2.1,
    signals: 89,
  },
  "MIDCAP NIFTY": {
    baseChange: 98.4,
    baseChangePct: 0.78,
    baseRsi: 66.8,
    baseVwapOffset: 0.32,
    baseTrend: "Bullish",
    baseConfidence: 93,
    rationale: "High-beta midcap trend continuation · Supertrend bullish · Strong market breadth",
    winRate: 84.1,
    profitFactor: 2.9,
    signals: 98,
  },
  "S&P 500": {
    baseChange: 24.5,
    baseChangePct: 0.42,
    baseRsi: 61.5,
    baseVwapOffset: 0.15,
    baseTrend: "Bullish",
    baseConfidence: 88,
    rationale: "Broad index strength · Large-cap tech rotation · Systematic flow support",
    winRate: 80.5,
    profitFactor: 2.45,
    signals: 160,
  },
  "NASDAQ 100": {
    baseChange: 95.8,
    baseChangePct: 0.51,
    baseRsi: 64.2,
    baseVwapOffset: 0.22,
    baseTrend: "Bullish",
    baseConfidence: 95,
    rationale: "Mega-cap tech momentum expansion · Semiconductor volume surge · CBOE call skew",
    winRate: 86.2,
    profitFactor: 3.1,
    signals: 210,
  },
  "DOW JONES": {
    baseChange: 110.2,
    baseChangePct: 0.26,
    baseRsi: 52.8,
    baseVwapOffset: 0.05,
    baseTrend: "Neutral",
    baseConfidence: 85,
    rationale: "Value & industrial cyclical consolidation · CBOE Put-Call Ratio at 0.92 balanced",
    winRate: 77.8,
    profitFactor: 2.2,
    signals: 175,
  },
};
