import { findLiveSupervisor } from "../lib/discovery.js";
import { spawn } from "node:child_process";

export interface StartOptions {
  detach?: boolean;
  resume?: boolean;
  headless?: boolean;
  uiDir?: string;
}

export async function startCommand(opts: StartOptions): Promise<void> {
  const existing = await findLiveSupervisor();
  if (existing) {
    console.log(`supervisor already running at http://localhost:${existing.port} (pid ${existing.pid})`);
    return;
  }
  const { Supervisor } = await import("@gemmapod/origin/supervisor");
  if (opts.detach) {
    const child = spawn(process.execPath, [process.argv[1]!, "start", ...(opts.resume ? ["--resume"] : [])], {
      detached: true,
      stdio: "ignore",
    });
    child.unref();
    console.log(`supervisor starting (detached, pid ${child.pid}). Use 'gemmapod list' to check.`);
    return;
  }
  const supervisor = new Supervisor({ headless: opts.headless, uiDir: opts.uiDir });
  await supervisor.start();
  if (opts.resume) {
    const resumed = await supervisor.resumeFromStateFile();
    console.log(`resumed ${resumed.length} pod(s): ${resumed.join(", ")}`);
  }
  console.log(`supervisor running at http://localhost:${supervisor.port()}. Ctrl-C to stop.`);
  await new Promise<void>(() => {});
}
