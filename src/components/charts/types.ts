import type {
  getDhanFundamentals,
  getDhanFinancials,
  getDhanNews,
  getDhanHoldings,
} from "@/lib/dhan.functions";

export type Fundamentals = Awaited<ReturnType<typeof getDhanFundamentals>>;
export type Financials = Awaited<ReturnType<typeof getDhanFinancials>>;
export type News = Awaited<ReturnType<typeof getDhanNews>>;
export type Holdings = Awaited<ReturnType<typeof getDhanHoldings>>;
