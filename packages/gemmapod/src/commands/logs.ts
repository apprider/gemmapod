import { findLiveSupervisor } from "../lib/discovery.js";
import { SupervisorClient } from "../lib/supervisorClient.js";

export interface LogsOptions {
  podId: string;
  follow?: boolean;
}

export async function logsCommand(opts: LogsOptions): Promise<void> {
  const disc = await findLiveSupervisor();
  if (!disc) {
    console.log("no supervisor running.");
    return;
  }
  const client = new SupervisorClient(disc);
  console.log(`Pod ${opts.podId} live event stream:`);
  const unsubscribe = client.streamPodEvents(opts.podId, (env) => {
    console.log(JSON.stringify(env));
  });
  if (!opts.follow) {
    setTimeout(() => { unsubscribe(); process.exit(0); }, 1000);
  } else {
    process.on("SIGINT", () => { unsubscribe(); process.exit(0); });
  }
}
