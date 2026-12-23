export interface RpcCallOptions<TInput> {
  data?: TInput;
  signal?: AbortSignal;
}

export type RpcFn<TInput, TOutput> = [TInput] extends [void]
  ? (opts?: { data?: undefined; signal?: AbortSignal }) => Promise<TOutput>
  : undefined extends TInput
    ? (opts?: { data?: TInput; signal?: AbortSignal }) => Promise<TOutput>
    : (opts: { data: TInput; signal?: AbortSignal }) => Promise<TOutput>;

export type RpcFromServer<F> = F extends { readonly __rpcTypes?: [infer I, infer O] }
  ? RpcFn<I, O>
  : never;

/**
 * Creates a type-safe browser RPC stub that invokes the corresponding POST /_rpc/:id endpoint.
 * Attaches the active Supabase session JWT when available.
 */
export function createRpcFn<F>(rpcId: string): RpcFromServer<F> {
  const fn = async (opts?: RpcCallOptions<unknown>): Promise<unknown> => {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (typeof window !== "undefined") {
      try {
        const { supabase } = await import("../integrations/supabase/client");
        if (supabase && typeof supabase.auth?.getSession === "function") {
          const { data } = await supabase.auth.getSession();
          const token = data?.session?.access_token;
          if (token) headers.Authorization = `Bearer ${token}`;
        }
      } catch {
        // Never block an RPC call if session lookup fails; server endpoints validate auth if required.
      }
    }

    const res = await fetch(`/_rpc/${rpcId}`, {
      method: "POST",
      credentials: "same-origin",
      headers,
      body: JSON.stringify(opts?.data ?? null),
      signal: opts?.signal,
    });

    const contentType = res.headers.get("content-type") ?? "";
    if (!res.ok) {
      if (contentType.includes("application/json")) {
        const errPayload = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(errPayload?.error || `RPC ${rpcId} failed (${res.status})`);
      }
      const text = await res.text().catch(() => "");
      throw new Error(text || `RPC ${rpcId} failed (${res.status})`);
    }

    return res.json();
  };

  return fn as unknown as RpcFromServer<F>;
}
