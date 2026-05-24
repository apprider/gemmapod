import { confirm, isCancel, cancel } from "@clack/prompts";
import { findLiveHost } from "../lib/discovery.js";
import { HostClient } from "../lib/hostClient.js";

export async function stopCommand(podId?: string): Promise<void> {
  const disc = await findLiveHost();
  if (!disc) {
    console.log("no host running.");
    return;
  }
  const client = new HostClient(disc);
  if (podId) {
    await client.stopPod(podId);
    console.log(`pod ${podId} stopped.`);
  } else {
    // Confirm before shutting down everything
    const pods = await client.listPods().catch(() => []);
    const runningCount = pods.filter((p) => p.status === "running").length;
    const warn = runningCount > 0
      ? `This will stop ${runningCount} running pod(s) and shut down the host.`
      : "This will shut down the host.";
    
    const ok = await confirm({
      message: `${warn} Continue?`,
      initialValue: true,
    });
    
    if (isCancel(ok) || !ok) {
      cancel("Cancelled.");
      process.exit(0);
    }
    
    await client.shutdown();
    console.log(`host shut down. All pods stopped.`);
  }
}
