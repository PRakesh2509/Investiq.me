import { createRpcFn } from "./rpc-client";
import type * as Server from "./rpc/listed-ipos.server";

export type { ListedIpo } from "./rpc/listed-ipos.server";

export const getListedIpos = createRpcFn<typeof Server.getListedIpos>("listed-ipos/getListedIpos");
