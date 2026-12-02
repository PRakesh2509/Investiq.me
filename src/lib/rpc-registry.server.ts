import * as m0 from "./rpc/dhan.server.ts";
import * as m1 from "./rpc/fno-continuous-engine.server.ts";
import * as m2 from "./rpc/fno-engine.server.ts";
import * as m3 from "./rpc/fno-intelligence.server.ts";
import * as m4 from "./rpc/funds.server.ts";
import * as m5 from "./rpc/groww.server.ts";
import * as m6 from "./rpc/indian-stocks.server.ts";
import * as m7 from "./rpc/ipo-research.server.ts";
import * as m8 from "./rpc/ipos.server.ts";
import * as m9 from "./rpc/listed-ipos.server.ts";
import * as m10 from "./rpc/sheets.server.ts";
import * as m11 from "./rpc/terminal-workstation.server.ts";
import * as m12 from "./rpc/terminal.server.ts";
import type { ServerFnExecutable } from "./server-fn.server.ts";

export const RPC_REGISTRY: Record<string, ServerFnExecutable<any, any>> = {
  "dhan/getDhanStatus": m0.getDhanStatus,
  "dhan/connectDhanAccount": m0.connectDhanAccount,
  "dhan/disconnectDhanAccount": m0.disconnectDhanAccount,
  "dhan/getDhanHoldings": m0.getDhanHoldings,
  "dhan/getDhanLiveChart": m0.getDhanLiveChart,
  "dhan/getDhanQuotes": m0.getDhanQuotes,
  "dhan/getDhanFundamentals": m0.getDhanFundamentals,
  "dhan/getDhanFinancials": m0.getDhanFinancials,
  "dhan/getDhanNews": m0.getDhanNews,
  "dhan/getDhanQuoteFn": m0.getDhanQuoteFn,
  "dhan/getDhanPositionsFn": m0.getDhanPositionsFn,
  "dhan/getDhanFundsFn": m0.getDhanFundsFn,
  "fno-continuous-engine/getContinuousFnoIntelligence": m1.getContinuousFnoIntelligence,
  "fno-engine/getFnoSignals": m2.getFnoSignals,
  "fno-intelligence/getOptionsChainWithGreeks": m3.getOptionsChainWithGreeks,
  "fno-intelligence/getAiTradeScore": m3.getAiTradeScore,
  "fno-intelligence/getMarketIntelligence": m3.getMarketIntelligence,
  "fno-intelligence/getFnoWorkstationIntelligence": m3.getFnoWorkstationIntelligence,
  "fno-intelligence/getProprietaryGreekViewChart": m3.getProprietaryGreekViewChart,
  "fno-intelligence/getRankedTradeCandidates": m3.getRankedTradeCandidates,
  "fno-intelligence/getStrategyScenarioAnalysis": m3.getStrategyScenarioAnalysis,
  "fno-intelligence/getBacktestModelValidation": m3.getBacktestModelValidation,
  "funds/getFundData": m4.getFundData,
  "groww/getLiveChart": m5.getLiveChart,
  "groww/getGrowwQuote": m5.getGrowwQuote,
  "groww/getGrowwStatus": m5.getGrowwStatus,
  "groww/getGrowwHoldings": m5.getGrowwHoldings,
  "indian-stocks/getIndianStockQuotes": m6.getIndianStockQuotes,
  "indian-stocks/getLiveStockChart": m6.getLiveStockChart,
  "ipo-research/getIpoResearch": m7.getIpoResearch,
  "ipos/getLiveIpos": m8.getLiveIpos,
  "listed-ipos/getListedIpos": m9.getListedIpos,
  "sheets/readPublicSheet": m10.readPublicSheet,
  "terminal-workstation/getTerminalMarketData": m11.getTerminalMarketData,
  "terminal-workstation/getTerminalBars": m11.getTerminalBars,
  "terminal-workstation/getGlobalTradingViewBoard": m11.getGlobalTradingViewBoard,
  "terminal/getBars": m12.getBars,
};
