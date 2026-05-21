import { findLiveSupervisor } from "../lib/discovery.js";
import { SupervisorClient } from "../lib/supervisorClient.js";

export async function stopCommand(podId?: string): Promise<void> {
  const disc = await findLiveSupervisor();
  if (!disc) {
    console.log("no supervisor running.");
    return;
  }
  const client = new SupervisorClient(disc);
  if (podId) {
    await client.stopPod(podId);
    console.log(`pod ${podId} stopped.`);
  } else {
    await client.shutdown();
    console.log(`supervisor shutting down.`);
  }
}
