import { findLiveHost } from "../lib/discovery.js";
import { HostClient } from "../lib/hostClient.js";

export interface LogsOptions {
  podId: string;
  follow?: boolean;
}

export async function logsCommand(opts: LogsOptions): Promise<void> {
  const disc = await findLiveHost();
  if (!disc) {
    console.log("no host running.");
    return;
  }
  const client = new HostClient(disc);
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
