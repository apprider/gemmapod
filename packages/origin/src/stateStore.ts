import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";

const DEFAULT_PATH = join(homedir(), ".gemmapod", "state.json");

export interface RegisteredPodSnapshot {
  podId: string;
  podDir: string;
  addedAt: number;
}

export interface SupervisorState {
  version: 1;
  pods: RegisteredPodSnapshot[];
}

export class StateStore {
  constructor(readonly path: string = DEFAULT_PATH) {}

  read(): SupervisorState {
    if (!existsSync(this.path)) return { version: 1, pods: [] };
    try {
      const raw = JSON.parse(readFileSync(this.path, "utf8")) as SupervisorState;
      if (raw?.version !== 1 || !Array.isArray(raw.pods)) return { version: 1, pods: [] };
      return raw;
    } catch {
      return { version: 1, pods: [] };
    }
  }

  write(state: SupervisorState): void {
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileSync(this.path, JSON.stringify(state, null, 2), { mode: 0o600 });
  }
}
