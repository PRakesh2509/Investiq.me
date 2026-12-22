import { createRpcFn } from "./rpc-client";
import type * as Server from "./rpc/premarket.server";

export type { PremarketIntelligenceSnapshot } from "./rpc/premarket.server";

export const getPremarketOverview = createRpcFn<typeof Server.getPremarketOverview>(
  "premarket/getPremarketOverview",
);

export const getPremarketHistory = createRpcFn<typeof Server.getPremarketHistory>(
  "premarket/getPremarketHistory",
);
