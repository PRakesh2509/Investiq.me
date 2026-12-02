import { createRpcFn } from "./rpc-client";
import type * as Server from "./rpc/fno-intelligence.server";

export type { FnoIntelligenceData } from "./rpc/fno-intelligence.server";

export const getOptionsChainWithGreeks = createRpcFn<typeof Server.getOptionsChainWithGreeks>(
  "fno-intelligence/getOptionsChainWithGreeks",
);
export const getAiTradeScore = createRpcFn<typeof Server.getAiTradeScore>(
  "fno-intelligence/getAiTradeScore",
);
export const getMarketIntelligence = createRpcFn<typeof Server.getMarketIntelligence>(
  "fno-intelligence/getMarketIntelligence",
);
export const getFnoWorkstationIntelligence = createRpcFn<
  typeof Server.getFnoWorkstationIntelligence
>("fno-intelligence/getFnoWorkstationIntelligence");
export const getProprietaryGreekViewChart = createRpcFn<typeof Server.getProprietaryGreekViewChart>(
  "fno-intelligence/getProprietaryGreekViewChart",
);
export const getRankedTradeCandidates = createRpcFn<typeof Server.getRankedTradeCandidates>(
  "fno-intelligence/getRankedTradeCandidates",
);
export const getStrategyScenarioAnalysis = createRpcFn<typeof Server.getStrategyScenarioAnalysis>(
  "fno-intelligence/getStrategyScenarioAnalysis",
);
export const getBacktestModelValidation = createRpcFn<typeof Server.getBacktestModelValidation>(
  "fno-intelligence/getBacktestModelValidation",
);
