import { createRpcFn } from "./rpc-client";
import type * as Server from "./rpc/fno-engine.server";

export const getFnoSignals = createRpcFn<typeof Server.getFnoSignals>(
  "fno-engine/getFnoSignals",
);
