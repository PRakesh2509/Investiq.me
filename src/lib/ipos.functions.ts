import { createRpcFn } from "./rpc-client";
import type * as Server from "./rpc/ipos.server";

export const getLiveIpos = createRpcFn<typeof Server.getLiveIpos>("ipos/getLiveIpos");
