export interface Fundamentals {
  ok: boolean;
  name?: string;
  sector?: string;
  industry?: string;
  summary?: string;
  marketCap?: number;
  marketCapFmt?: string;
  peTTM?: number;
  pbRatio?: number;
  debtToEquity?: number;
  roe?: number;
  epsTTM?: number;
  dividendYield?: number;
  bookValue?: number;
  recommendationKey?: string;
  targetMean?: number;
  fiftyTwoWeekHigh?: number;
  fiftyTwoWeekLow?: number;
  error?: string;
}

export interface Financials {
  ok: boolean;
  quarterly?: Array<Record<string, unknown>>;
  yearly?: Array<Record<string, unknown>>;
  error?: string;
}

export interface News {
  ok: boolean;
  items?: Array<{
    title: string;
    link?: string;
    publisher?: string;
    publishedAt?: string;
  }>;
  error?: string;
}

export interface SectorAllocationData {
  ok: boolean;
  name?: string;
  sectorWeightings?: Array<{ name: string; pct: number }>;
  error?: string;
}
