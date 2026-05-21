import type { MiddlewareHandler } from "hono";
import type { Context } from "hono";

export interface AuthConfig {
  token: string;
}

export function tokenAuth(cfg: AuthConfig): MiddlewareHandler {
  return async (c, next) => {
    const provided = c.req.header("X-Gemmapod-Token");
    if (provided !== cfg.token) {
      return c.json({ error: "unauthorized" }, 401);
    }
    await next();
  };
}

export function isLoopbackRequest(c: Context): boolean {
  return hostIsLoopback(c.req.header("Host")) && originIsLoopback(c.req.header("Origin"));
}

function hostIsLoopback(host: string | undefined): boolean {
  if (!host) return false;
  const hostname = extractHostname(host);
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1";
}

function originIsLoopback(origin: string | undefined): boolean {
  if (!origin) return true;  // CLI / no-origin client
  try {
    const hostname = new URL(origin).hostname;
    return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1";
  } catch {
    return false;
  }
}

function extractHostname(hostHeader: string): string {
  // IPv6 literal: "[::1]:8080" or "[::1]"
  if (hostHeader.startsWith("[")) {
    const end = hostHeader.indexOf("]");
    return end > 0 ? hostHeader.slice(1, end) : hostHeader;
  }
  // IPv4 / hostname: "127.0.0.1:8080" or "localhost"
  const colon = hostHeader.indexOf(":");
  return colon === -1 ? hostHeader : hostHeader.slice(0, colon);
}
