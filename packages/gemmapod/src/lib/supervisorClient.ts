import type { DiscoveryRecord } from "@gemmapod/origin/discovery";

export interface PodSummary {
  id: string;
  name: string;
  dir: string;
  model: string;
  signalUrl: string;
  status: string;
  peers: number;
  lastError?: string;
}

export class SupervisorClient {
  constructor(private readonly disc: DiscoveryRecord) {}

  private url(p: string): string {
    return `http://127.0.0.1:${this.disc.port}${p}`;
  }

  private headers(): Record<string, string> {
    return { "X-Gemmapod-Token": this.disc.token, "Content-Type": "application/json" };
  }

  async ping(): Promise<{ pid: number; version: string; podCount: number; startedAt: number }> {
    const r = await fetch(this.url("/api/v1/supervisor"), { headers: this.headers() });
    if (!r.ok) throw new Error(`supervisor not reachable: ${r.status}`);
    return r.json() as Promise<{ pid: number; version: string; podCount: number; startedAt: number }>;
  }

  async listPods(): Promise<PodSummary[]> {
    const r = await fetch(this.url("/api/v1/pods"), { headers: this.headers() });
    if (!r.ok) throw new Error(`list pods failed: ${r.status}`);
    const data = (await r.json()) as { pods: PodSummary[] };
    return data.pods;
  }

  async addPod(dir: string, opts: { model?: string } = {}): Promise<{ podId: string; model?: string }> {
    const r = await fetch(this.url("/api/v1/pods"), {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({ dir, ...(opts.model ? { model: opts.model } : {}) }),
    });
    if (!r.ok) {
      const err = (await r.json().catch(() => ({}))) as { error?: string };
      throw new Error(err.error ?? `add pod failed: ${r.status}`);
    }
    return r.json() as Promise<{ podId: string; model?: string }>;
  }

  async stopPod(podId: string): Promise<void> {
    const r = await fetch(this.url(`/api/v1/pods/${encodeURIComponent(podId)}/stop`), {
      method: "POST",
      headers: this.headers(),
    });
    if (!r.ok) throw new Error(`stop pod failed: ${r.status}`);
  }

  async shutdown(): Promise<void> {
    await fetch(this.url("/api/v1/supervisor/shutdown"), {
      method: "POST",
      headers: this.headers(),
    });
  }

  streamPodEvents(podId: string, onEvent: (env: unknown) => void): () => void {
    const ctrl = new AbortController();
    void (async () => {
      const r = await fetch(this.url(`/api/v1/pods/${encodeURIComponent(podId)}/events/stream`), {
        headers: this.headers(),
        signal: ctrl.signal,
      });
      if (!r.body) return;
      const reader = r.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          const m = line.match(/^data: (.+)$/m);
          if (m) onEvent(JSON.parse(m[1]!));
        }
      }
    })().catch(() => { /* aborted or net error */ });
    return () => ctrl.abort();
  }
}
