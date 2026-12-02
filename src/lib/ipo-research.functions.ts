import { createRpcFn } from "./rpc-client";
import type * as Server from "./rpc/ipo-research.server";

export const getIpoResearch = createRpcFn<typeof Server.getIpoResearch>(
  "ipo-research/getIpoResearch",
);
