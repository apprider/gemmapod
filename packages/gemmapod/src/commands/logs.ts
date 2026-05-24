import { findLiveHost } from "../lib/discovery.js";
import { HostClient } from "../lib/hostClient.js";
import { resolveAgent } from "../lib/agentRegistry.js";

export interface LogsOptions {
  podId: string;
  follow?: boolean;
}

export async function logsCommand(opts: LogsOptions): Promise<void> {
  // Try to resolve as a saved agent name
  const agent = resolveAgent(opts.podId);
  const resolvedId = agent ? agent.slug : opts.podId;

  const disc = await findLiveHost();
  if (!disc) {
    console.log("no host running.");
    return;
  }
  const client = new HostClient(disc);
  console.log(`Pod ${resolvedId} live event stream:`);
  const unsubscribe = client.streamPodEvents(resolvedId, (env) => {
    console.log(JSON.stringify(env));
  });
  if (!opts.follow) {
    setTimeout(() => { unsubscribe(); process.exit(0); }, 1000);
  } else {
    process.on("SIGINT", () => { unsubscribe(); process.exit(0); });
  }
}
