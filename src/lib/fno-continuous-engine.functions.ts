import { createRpcFn } from "./rpc-client";
import type * as Server from "./rpc/fno-continuous-engine.server";

export type { ContinuousFnoData } from "./rpc/fno-continuous-engine.server";

export const getContinuousFnoIntelligence = createRpcFn<
  typeof Server.getContinuousFnoIntelligence
>("fno-continuous-engine/getContinuousFnoIntelligence");
