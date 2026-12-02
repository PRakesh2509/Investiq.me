import { createRpcFn } from "./rpc-client";
import type * as Server from "./rpc/sheets.server";

export const readPublicSheet = createRpcFn<typeof Server.readPublicSheet>(
  "sheets/readPublicSheet",
);
