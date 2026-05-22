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
    await client.shutdown();
    console.log(`host shutting down.`);
  }
}
