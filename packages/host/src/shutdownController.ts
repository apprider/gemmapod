export interface ShutdownControllerOptions {
  drainTimeoutMs: number;
  onGraceful: () => Promise<void>;
  onForce: () => void;
  log?: (line: string) => void;
}

export interface ShutdownController {
  trigger(reason: string): Promise<void>;
}

export function createShutdownController(opts: ShutdownControllerOptions): ShutdownController {
  const log = opts.log ?? ((line) => console.log(line));
  let pressCount = 0;
  let gracefulPromise: Promise<void> | null = null;

  async function runGraceful(): Promise<void> {
    log("");
    log("Ctrl+C again to quit. Finishing in-flight chats…");
    const drained = opts.onGraceful();
    const timeout = new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), opts.drainTimeoutMs));
    const result = await Promise.race([drained.then(() => "done" as const), timeout]);
    if (result === "timeout") {
      log("Drain timed out; quitting anyway.");
      opts.onForce();
      return;
    }
    log("gemmapod stopped. Discovery file removed. Bye.");
  }

  return {
    trigger(_reason: string): Promise<void> {
      pressCount++;
      if (pressCount === 1) {
        gracefulPromise = runGraceful().catch((e) => {
          log(`shutdown error: ${(e as Error).message}`);
        });
        return gracefulPromise;
      }
      log("Forced quit.");
      opts.onForce();
      return gracefulPromise ?? Promise.resolve();
    },
  };
}
