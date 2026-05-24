import { Hono } from "hono";
import { cors } from "hono/cors";
import { serveStatic } from "@hono/node-server/serve-static";
import { serve } from "@hono/node-server";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readFile, writeFile, readdir } from "node:fs/promises";
import { parse as parseToml } from "smol-toml";
import { tokenAuth, isLoopbackRequest } from "./auth.js";
import type { Context } from "hono";
import type { PodRegistry } from "./podRegistry.js";
import type { EventBus } from "./eventBus.js";
import type { ConversationStore } from "./conversationStore.js";
import type { EventFilter } from "./events.js";
import type { PodRuntimeConfig } from "./podRuntime.js";

export const DEFAULT_SUPERVISOR_PORT = 57447;
export const DEFAULT_PORT_FALLBACK_COUNT = 10;

export function defaultPortCandidates(): number[] {
  return Array.from({ length: DEFAULT_PORT_FALLBACK_COUNT }, (_, i) => DEFAULT_SUPERVISOR_PORT + i);
}

export async function tryBindPorts(
  candidates: number[],
  hostname = "127.0.0.1",
): Promise<{ port: number; close(): Promise<void> }> {
  const { createServer } = await import("node:net");
  for (const port of candidates) {
    const srv = createServer();
    const ok = await new Promise<boolean>((resolve, reject) => {
      const onErr = (e: NodeJS.ErrnoException): void => {
        if (e.code === "EADDRINUSE" || e.code === "EACCES") {
          srv.close(() => resolve(false));
        } else {
          srv.close(() => reject(e));
        }
      };
      srv.once("error", onErr);
      srv.listen(port, hostname, () => {
        srv.removeListener("error", onErr);
        resolve(true);
      });
    });
    if (ok) {
      return {
        port,
        close: () => new Promise((res) => srv.close(() => res())),
      };
    }
  }
  throw new Error(
    `no free port in range ${candidates[0]}..${candidates[candidates.length - 1]}. ` +
    `Pass --port <n> to use a specific port.`,
  );
}

export interface HttpServerConfig {
  token: string;
  version: string;
  startedAt: number;
  pid: number;
  registry: PodRegistry;
  bus: EventBus;
  conversations: ConversationStore;
  ollamaUrl: string;
  apiKey?: string;
  uiDir?: string;
  headless?: boolean;
  /** Ordered list of ports to try. Defaults to 57447..57456. */
  portCandidates?: number[];
}

export interface RunningServer {
  port: number;
  close(): Promise<void>;
}

export async function startHttpServer(cfg: HttpServerConfig): Promise<RunningServer> {
  const app = new Hono();

  app.use("*", cors({
    origin: (origin) => {
      if (!origin) return origin;
      if (/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) return origin;
      return null;
    },
    allowHeaders: ["Content-Type", "X-Gemmapod-Token"],
  }));

  // /auth — returns the token to loopback callers only. The ONLY endpoint
  // that does not require the token (the bundled dashboard fetches its
  // token here on load).
  app.get("/auth", (c) => {
    if (!isLoopbackRequest(c)) return c.json({ error: "not loopback" }, 403);
    return c.json({ token: cfg.token });
  });

  // Every /api/v1/* request requires the token.
  app.use("/api/v1/*", tokenAuth({ token: cfg.token }));

  // ─ Host control plane ─
  app.get("/api/v1/host", (c) =>
    c.json({
      pid: cfg.pid,
      version: cfg.version,
      startedAt: cfg.startedAt,
      podCount: cfg.registry.list().length,
    }),
  );

  app.post("/api/v1/host/shutdown", (c) => {
    setTimeout(() => process.kill(cfg.pid, "SIGINT"), 50);
    return c.json({ ok: true });
  });

  // ─ Pod plane ─
  app.get("/api/v1/pods", (c) =>
    c.json({
      pods: cfg.registry.list().map((p) => ({
        id: p.podId,
        name: p.manifest.name,
        dir: p.podDir,
        model: p.model,
        signalUrl: p.signalUrl,
        status: p.status,
        peers: p.peers.length,
        lastError: p.lastError,
        signalState: p.signalState,
        signalLastError: p.signalLastError,
      })),
    }),
  );

  app.post("/api/v1/pods", async (c) => {
    const body = await c.req.json<{ dir?: string; model?: string }>();
    if (!body.dir) return c.json({ error: "dir required" }, 400);
    const config = await loadPodConfigFromDir(body.dir);
    if (body.model) {
      config.model = body.model;
      config.manifest.model = body.model;
    }
    try {
      await cfg.registry.add(config);
      return c.json({ ok: true, podId: config.podId, model: config.model }, 201);
    } catch (e) {
      return c.json({ error: (e as Error).message }, 409);
    }
  });

  app.get("/api/v1/pods/:id", (c) => {
    const pod = cfg.registry.get(c.req.param("id"));
    if (!pod) return c.json({ error: "not found" }, 404);
    return c.json({
      id: pod.podId,
      name: pod.manifest.name,
      dir: pod.podDir,
      model: pod.model,
      signalUrl: pod.signalUrl,
      status: pod.status,
      lastError: pod.lastError,
      peers: pod.peers,
      signalState: pod.signalState,
      signalLastError: pod.signalLastError,
    });
  });

  app.post("/api/v1/pods/:id/stop", async (c) => {
    await cfg.registry.remove(c.req.param("id"));
    return c.json({ ok: true });
  });

  app.post("/api/v1/pods/:id/pause", async (c) => {
    const pod = cfg.registry.get(c.req.param("id"));
    if (!pod) return c.json({ error: "not found" }, 404);
    await pod.pause();
    return c.json({ ok: true, status: "paused" });
  });

  app.post("/api/v1/pods/:id/resume", async (c) => {
    const pod = cfg.registry.get(c.req.param("id"));
    if (!pod) return c.json({ error: "not found" }, 404);
    await pod.resume();
    return c.json({ ok: true, status: "running" });
  });

  app.post("/api/v1/pods/:id/restart", async (c) => {
    const id = c.req.param("id");
    const pod = cfg.registry.get(id);
    if (!pod) return c.json({ error: "not found" }, 404);
    const dir = pod.podDir;
    await cfg.registry.remove(id);
    const config = await loadPodConfigFromDir(dir);
    await cfg.registry.add(config);
    return c.json({ ok: true });
  });

  app.get("/api/v1/pods/:id/peers", (c) => {
    const pod = cfg.registry.get(c.req.param("id"));
    if (!pod) return c.json({ error: "not found" }, 404);
    return c.json({ peers: pod.peers });
  });

  app.get("/api/v1/pods/:id/peers/:peerId/messages", (c) => {
    const pod = cfg.registry.get(c.req.param("id"));
    if (!pod) return c.json({ error: "not found" }, 404);
    const peerId = c.req.param("peerId");
    const conv = cfg.conversations.get(pod.podId, peerId);
    return c.json({ messages: conv?.messages ?? [], updatedAt: conv?.updatedAt ?? null });
  });

  // ─ Sidecar data sources ─
  app.get("/api/v1/pods/:id/data", async (c) => {
    const pod = cfg.registry.get(c.req.param("id"));
    if (!pod) return c.json({ error: "not found" }, 404);
    const dir = pod.podDir;
    try {
      const entries = await readdir(dir);
      const sidecars = entries.filter((e) => e.endsWith(".json") && e !== "pod.toml").map((e) => ({
        filename: e,
        path: path.join(dir, e),
      }));
      return c.json({ sidecars });
    } catch {
      return c.json({ sidecars: [] });
    }
  });

  app.get("/api/v1/pods/:id/data/:filename", async (c) => {
    const pod = cfg.registry.get(c.req.param("id"));
    if (!pod) return c.json({ error: "not found" }, 404);
    const filename = c.req.param("filename");
    // Prevent path traversal
    if (filename.includes("..") || filename.includes("/")) {
      return c.json({ error: "invalid filename" }, 400);
    }
    const filePath = path.join(pod.podDir, filename);
    try {
      const content = await readFile(filePath, "utf8");
      const parsed = JSON.parse(content);
      return c.json({ filename, content: parsed });
    } catch {
      return c.json({ error: "file not found or invalid" }, 404);
    }
  });

  app.put("/api/v1/pods/:id/data/:filename", async (c) => {
    const pod = cfg.registry.get(c.req.param("id"));
    if (!pod) return c.json({ error: "not found" }, 404);
    const filename = c.req.param("filename");
    if (filename.includes("..") || filename.includes("/")) {
      return c.json({ error: "invalid filename" }, 400);
    }
    const body = await c.req.json<{ content: Record<string, unknown> }>();
    if (!body.content || typeof body.content !== "object") {
      return c.json({ error: "content required" }, 400);
    }
    const filePath = path.join(pod.podDir, filename);
    try {
      await writeFile(filePath, JSON.stringify(body.content, null, 2) + "\n");
      return c.json({ ok: true, filename });
    } catch (e) {
      return c.json({ error: (e as Error).message }, 500);
    }
  });

  // ─ Dashboard chat ─
  app.post("/api/v1/pods/:id/chat", async (c) => {
    const pod = cfg.registry.get(c.req.param("id"));
    if (!pod) return c.json({ error: "not found" }, 404);
    const body = await c.req.json<{ message?: string; peerId?: string }>();
    if (!body.message?.trim()) return c.json({ error: "message required" }, 400);
    // Fire-and-forget: response flows via SSE event stream
    pod.ingestChatMessage(body.message.trim(), body.peerId ?? "dashboard").catch((e) => {
      console.error(`[host] dashboard chat error for pod ${pod.podId}:`, e);
    });
    return c.json({ ok: true });
  });

  app.get("/api/v1/pods/:id/peers/:peerId/events/stream", (c) =>
    sseStream(c, cfg.bus, {
      scope: "conversation",
      podId: c.req.param("id"),
      peerId: c.req.param("peerId"),
    }),
  );

  app.get("/api/v1/pods/:id/events/stream", (c) =>
    sseStream(c, cfg.bus, { scope: "pod", podId: c.req.param("id") }),
  );

  app.get("/api/v1/events/stream", (c) => sseStream(c, cfg.bus, { scope: "all" }));

  // Shared provider probe handler — tries OpenAI-compatible /v1/models first,
  // then falls back to Ollama /api/tags for backward compat.
  const probeProvider = async (c: Context): Promise<Response> => {
    const headers: Record<string, string> = {};
    if (cfg.apiKey) headers["Authorization"] = `Bearer ${cfg.apiKey}`;

    // Try OpenAI-compatible /v1/models first
    try {
      // Normalize URL: strip trailing slash, ensure /v1 suffix (same logic as buildModelConfig)
      let baseUrl = cfg.ollamaUrl.replace(/\/+$/, "");
      if (!baseUrl.endsWith("/v1")) baseUrl += "/v1";
      const res = await fetch(`${baseUrl}/models`, {
        headers,
        signal: AbortSignal.timeout(3000),
      });
      if (res.ok) {
        const data = (await res.json()) as { data?: Array<{ id: string }> };
        return c.json({
          url: cfg.ollamaUrl,
          connected: true,
          format: "openai",
          models: (data.data ?? []).map((m) => m.id),
        });
      }
    } catch {
      // fall through to Ollama probe
    }

    // Fallback: Ollama /api/tags
    try {
      const res = await fetch(`${cfg.ollamaUrl}/api/tags`, { signal: AbortSignal.timeout(3000) });
      if (!res.ok) throw new Error("not ok");
      const data = (await res.json()) as { models?: Array<{ name: string }> };
      return c.json({ url: cfg.ollamaUrl, connected: true, format: "ollama", models: (data.models ?? []).map((m) => m.name) });
    } catch {
      return c.json({ url: cfg.ollamaUrl, connected: false, models: [] });
    }
  };

  app.get("/api/v1/models", probeProvider);
  // Backward compat: old path kept for dashboards/scripts that reference it.
  app.get("/api/v1/ollama", probeProvider);

  // ─ Static dashboard ─ (skipped in --headless)
  if (!cfg.headless) {
    const staticAbs = cfg.uiDir
      ? path.resolve(cfg.uiDir)
      : path.join(path.dirname(fileURLToPath(import.meta.url)), "dashboard", "static");
    const staticRel = path.relative(process.cwd(), staticAbs) || ".";
    app.get("/", serveStatic({ path: path.join(staticRel, "index.html") }));
    app.get("/*", serveStatic({ root: staticRel }));
  }

  // tryBindPorts probes ports with a raw net.createServer(), then we close
  // and hand the chosen port to @hono/node-server. There is a tiny race
  // where another process could grab the port in the gap — acceptable for
  // our single-machine, user-local host where a collision would be
  // caught by the second bind below failing loudly.
  const candidates = cfg.portCandidates ?? defaultPortCandidates();
  const probe = await tryBindPorts(candidates);
  const chosenPort = probe.port;
  await probe.close();

  return new Promise<RunningServer>((resolve, reject) => {
    const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: chosenPort }, (info) => {
      const port = (info as { port: number }).port;
      resolve({
        port,
        close: () => new Promise<void>((res) => server.close(() => res())),
      });
    });
    server.on("error", reject);
  });
}

function sseStream(_c: Context, bus: EventBus, filter: EventFilter): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      controller.enqueue(encoder.encode(":ok\n\n"));
      const sub = bus.subscribe(filter);
      try {
        for await (const env of sub) {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(env)}\n\n`));
        }
      } catch {
        // subscription closed
      } finally {
        controller.close();
      }
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    },
  });
}

async function loadPodConfigFromDir(dir: string): Promise<PodRuntimeConfig> {
  const tomlText = await readFile(path.join(dir, "pod.toml"), "utf8");
  const raw = parseToml(tomlText) as {
    name?: string;
    id?: string;
    model?: string;
    system_prompt?: string;
    llm?: { provider?: string; provider_url?: string; model?: string };
    transport?: {
      dartc?: { signal_url?: string; pod_id?: string };
      /** @deprecated legacy key; read as fallback. */
      webrtc?: { signal_url?: string; pod_id?: string };
    };
  };
  const dartcCfg = raw.transport?.dartc ?? raw.transport?.webrtc;
  const podId = dartcCfg?.pod_id ?? raw.id ?? path.basename(dir);
  // Prefer [llm].model > top-level model > default
  const model = raw.llm?.model ?? raw.model ?? "gemma4:e4b";
  return {
    podId,
    podDir: path.resolve(dir),
    manifest: {
      name: raw.name ?? podId,
      systemPrompt: raw.system_prompt ?? "",
      model,
      ownerPublicKey: "",     // populated by manifest verifier at chat time
      signature: "",
      raw: raw as Record<string, unknown>,
    },
    signalUrl: dartcCfg?.signal_url ?? "https://signal.gemmapod.com/signal",
    model,
  };
}
