import { createRpcFn } from "./rpc-client";
import type * as Server from "./rpc/groww.server";

export type ChartPoint = { t: number; price: number; volume: number };

export const getLiveChart = createRpcFn<typeof Server.getLiveChart>("groww/getLiveChart");
export const getGrowwQuote = createRpcFn<typeof Server.getGrowwQuote>("groww/getGrowwQuote");
export const getGrowwStatus = createRpcFn<typeof Server.getGrowwStatus>("groww/getGrowwStatus");
export const getGrowwHoldings = createRpcFn<typeof Server.getGrowwHoldings>(
  "groww/getGrowwHoldings",
);
