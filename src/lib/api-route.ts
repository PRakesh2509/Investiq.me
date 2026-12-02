export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "OPTIONS" | "HEAD";

export interface ApiHandlerContext {
  request: Request;
}

export type ApiHandlerFn = (ctx: ApiHandlerContext) => Promise<Response> | Response;

export interface ApiRouteConfig {
  server: {
    handlers: Partial<Record<HttpMethod, ApiHandlerFn>>;
  };
}

export interface ApiRouteDefinition {
  path: string;
  options: ApiRouteConfig;
}

/**
 * Lightweight framework-independent replacement for TanStack Router's createFileRoute on /api/* endpoints.
 */
export function defineApiRoute(path: string) {
  return (config: ApiRouteConfig): ApiRouteDefinition => ({
    path,
    options: config,
  });
}
