import { createRpcFn } from "./rpc-client";
import type * as Server from "./rpc/upstox.server";

export type ChartPoint = { t: number; price: number; volume: number };

export const getLiveChart = createRpcFn<typeof Server.getLiveChart>("upstox/getLiveChart");
export const getUpstoxQuote = createRpcFn<typeof Server.getUpstoxQuote>("upstox/getUpstoxQuote");
export const getUpstoxStatus = createRpcFn<typeof Server.getUpstoxStatus>("upstox/getUpstoxStatus");
