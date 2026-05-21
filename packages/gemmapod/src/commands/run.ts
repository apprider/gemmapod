import path from "node:path";
import { findLiveSupervisor } from "../lib/discovery.js";
import { SupervisorClient } from "../lib/supervisorClient.js";
import { intro, log, outro } from "@clack/prompts";

export interface RunOptions {
  podPathOrToml: string;
}

export async function runCommand(opts: RunOptions): Promise<void> {
  intro("gemmapod run");
  const podDir = resolvePodDir(opts.podPathOrToml);
  const existing = await findLiveSupervisor();
  if (existing) {
    const client = new SupervisorClient(existing);
    const { podId } = await client.addPod(podDir);
    log.success(`pod ${podId} added — dashboard: http://localhost:${existing.port}`);
    outro(`added to existing supervisor (pid ${existing.pid})`);
    return;
  }
  // No supervisor: spawn foreground.
  const { Supervisor } = await import("@gemmapod/origin/supervisor");
  const supervisor = new Supervisor();
  await supervisor.start();
  await supervisor.addPodFromDir(podDir);
  log.success(`pod started — dashboard: http://localhost:${supervisor.port()}`);
  log.info("Ctrl-C to stop the supervisor and all pods.");
  // Block forever; SIGINT handler in Supervisor calls shutdown + exit.
  await new Promise<void>(() => {});
}

function resolvePodDir(input: string): string {
  if (input.endsWith("pod.toml")) return path.dirname(path.resolve(input));
  return path.resolve(input);
}

/** @deprecated Use runCommand instead. Kept for create.ts compatibility. */
export async function cmdRun(dirOrToml: string, _opts: { model?: string; dashboard?: boolean } = {}): Promise<void> {
  return runCommand({ podPathOrToml: dirOrToml });
}
