import { createRpcFn } from "./rpc-client";
import type * as Server from "./rpc/terminal.server";

export interface Bar {
  time: number; // unix seconds
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export const getBars = createRpcFn<typeof Server.getBars>("terminal/getBars");
