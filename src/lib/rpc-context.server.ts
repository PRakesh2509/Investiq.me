import { AsyncLocalStorage } from "node:async_hooks";

const rpcRequestStorage = new AsyncLocalStorage<Request>();

/**
 * Runs a server RPC handler with the originating Request bound in AsyncLocalStorage.
 */
export function runWithRpcRequest<T>(request: Request, fn: () => Promise<T> | T): Promise<T> {
  return Promise.resolve(rpcRequestStorage.run(request, fn));
}

/**
 * Retrieves the current Request inside a server RPC handler.
 */
export function getRpcRequest(): Request | undefined {
  return rpcRequestStorage.getStore();
}
