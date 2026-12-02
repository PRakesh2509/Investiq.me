import { createRpcFn } from "./rpc-client";
import type * as Server from "./rpc/indian-stocks.server";

export type { LiveStockQuote, StockChartPoint, StockChartMeta } from "./rpc/indian-stocks.server";

export const getIndianStockQuotes = createRpcFn<typeof Server.getIndianStockQuotes>(
  "indian-stocks/getIndianStockQuotes",
);
export const getLiveStockChart = createRpcFn<typeof Server.getLiveStockChart>(
  "indian-stocks/getLiveStockChart",
);
