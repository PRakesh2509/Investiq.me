import { runWithRpcRequest } from "./rpc-context.server.ts";

export interface ServerFnExecutable<TInput = void, TOutput = unknown> {
  (opts?: { data?: TInput }): Promise<TOutput>;
  execute: (rawInput: unknown, request?: Request) => Promise<TOutput>;
  readonly __rpcTypes?: [TInput, TOutput];
}

class ValidationError extends Error {
  statusCode = 400;
}

export function createServerFn(_opts?: { method?: "GET" | "POST" }) {
  return {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    validator<TInput>(validate: (raw: any) => TInput) {
      return {
        handler<TOutput>(
          fn: (ctx: { data: TInput }) => Promise<TOutput> | TOutput,
        ): ServerFnExecutable<TInput, TOutput> {
          const execute = async (rawInput: unknown, request?: Request): Promise<TOutput> => {
            let parsed: TInput;
            try {
              parsed = validate(rawInput);
            } catch (err) {
              const msg = err instanceof Error ? err.message : "Invalid RPC input";
              throw new ValidationError(msg);
            }
            const run = () => Promise.resolve(fn({ data: parsed }));
            return request ? runWithRpcRequest(request, run) : run();
          };
          const callable = ((opts?: { data?: TInput }) =>
            execute(opts?.data)) as ServerFnExecutable<TInput, TOutput>;
          callable.execute = execute;
          return callable;
        },
      };
    },
    handler<TOutput>(
      fn: (ctx: { data: void }) => Promise<TOutput> | TOutput,
    ): ServerFnExecutable<void, TOutput> {
      const execute = async (_rawInput: unknown, request?: Request): Promise<TOutput> => {
        const run = () => Promise.resolve(fn({ data: undefined as void }));
        return request ? runWithRpcRequest(request, run) : run();
      };
      const callable = (() => execute(undefined)) as ServerFnExecutable<void, TOutput>;
      callable.execute = execute;
      return callable;
    },
  };
}
