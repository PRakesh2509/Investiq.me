import { createRpcFn } from "./rpc-client";
import type * as DhanServer from "./rpc/dhan.server";

export type DhanChartPoint = { t: number; price: number; volume: number };

export const getDhanStatus = createRpcFn<typeof DhanServer.getDhanStatus>("dhan/getDhanStatus");
export const connectDhanAccount = createRpcFn<typeof DhanServer.connectDhanAccount>(
  "dhan/connectDhanAccount",
);
export const disconnectDhanAccount = createRpcFn<typeof DhanServer.disconnectDhanAccount>(
  "dhan/disconnectDhanAccount",
);
export const getDhanHoldings = createRpcFn<typeof DhanServer.getDhanHoldings>(
  "dhan/getDhanHoldings",
);
export const getDhanLiveChart = createRpcFn<typeof DhanServer.getDhanLiveChart>(
  "dhan/getDhanLiveChart",
);
export const getDhanQuotes = createRpcFn<typeof DhanServer.getDhanQuotes>("dhan/getDhanQuotes");
export const getDhanFundamentals = createRpcFn<typeof DhanServer.getDhanFundamentals>(
  "dhan/getDhanFundamentals",
);
export const getDhanFinancials = createRpcFn<typeof DhanServer.getDhanFinancials>(
  "dhan/getDhanFinancials",
);
export const getDhanNews = createRpcFn<typeof DhanServer.getDhanNews>("dhan/getDhanNews");
export const getDhanQuoteFn = createRpcFn<typeof DhanServer.getDhanQuoteFn>("dhan/getDhanQuoteFn");
export const getDhanPositionsFn = createRpcFn<typeof DhanServer.getDhanPositionsFn>(
  "dhan/getDhanPositionsFn",
);
export const getDhanFundsFn = createRpcFn<typeof DhanServer.getDhanFundsFn>("dhan/getDhanFundsFn");
