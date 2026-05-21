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
  const host = c.req.header("Host") ?? "";
  const hostname = host.split(":")[0]!;
  if (hostname !== "127.0.0.1" && hostname !== "localhost") return false;
  const origin = c.req.header("Origin");
  if (!origin) return true;  // CLI / no-origin client
  const originHost = origin.replace(/^https?:\/\//, "").split(":")[0]!;
  return originHost === "127.0.0.1" || originHost === "localhost";
}
