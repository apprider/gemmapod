import { PodRuntime } from "./podRuntime.js";
import type { SupervisorAdapter } from "./supervisorAdapter.js";
import type { PodRuntimeConfig } from "./podRuntime.js";
import { StateStore, type SupervisorState } from "./stateStore.js";

interface RegistryEntry {
  runtime: PodRuntime;
  addedAt: number;
  podDir: string;
}

export class PodRegistry {
  private readonly pods = new Map<string, RegistryEntry>();

  constructor(
    private readonly adapter: SupervisorAdapter,
    private readonly state: StateStore,
  ) {}

  async add(config: PodRuntimeConfig): Promise<PodRuntime> {
    if (this.pods.has(config.podId)) {
      throw new Error(`pod ${config.podId} is already registered`);
    }
    const runtime = new PodRuntime(config, this.adapter);
    const entry: RegistryEntry = { runtime, addedAt: Date.now(), podDir: config.podDir };
    this.pods.set(config.podId, entry);
    this.adapter.emitEvent({
      scope: "supervisor",
      event: {
        id: `${Date.now()}`,
        type: "pod_added",
        message: `pod ${config.podId} added`,
        timestamp: Date.now(),
      },
    });
    this.persist();
    try {
      await runtime.start();
    } catch (e) {
      this.pods.delete(config.podId);
      this.persist();
      throw e;
    }
    return runtime;
  }

  async remove(podId: string): Promise<void> {
    const entry = this.pods.get(podId);
    if (!entry) return;
    await entry.runtime.stop();
    this.pods.delete(podId);
    this.adapter.emitEvent({
      scope: "supervisor",
      event: {
        id: `${Date.now()}`,
        type: "pod_removed",
        message: `pod ${podId} removed`,
        timestamp: Date.now(),
      },
    });
    this.persist();
  }

  get(podId: string): PodRuntime | undefined {
    return this.pods.get(podId)?.runtime;
  }

  list(): PodRuntime[] {
    return Array.from(this.pods.values(), (e) => e.runtime);
  }

  snapshot(): SupervisorState {
    return {
      version: 1,
      pods: Array.from(this.pods.values(), (e) => ({
        podId: e.runtime.podId,
        podDir: e.podDir,
        addedAt: e.addedAt,
      })),
    };
  }

  async shutdown(): Promise<void> {
    for (const entry of this.pods.values()) {
      try { await entry.runtime.stop(); } catch { /* swallow during shutdown */ }
    }
    this.pods.clear();
  }

  private persist(): void {
    try { this.state.write(this.snapshot()); } catch { /* state file is best-effort */ }
  }
}
