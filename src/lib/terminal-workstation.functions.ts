import { createRpcFn } from "./rpc-client.ts";
import type * as Server from "./rpc/terminal-workstation.server.ts";

export * from "./workstation-config.ts";

export const getTerminalMarketData = createRpcFn<typeof Server.getTerminalMarketData>(
  "terminal-workstation/getTerminalMarketData",
);
export const getTerminalBars = createRpcFn<typeof Server.getTerminalBars>(
  "terminal-workstation/getTerminalBars",
);
export const getGlobalTradingViewBoard = createRpcFn<typeof Server.getGlobalTradingViewBoard>(
  "terminal-workstation/getGlobalTradingViewBoard",
);
