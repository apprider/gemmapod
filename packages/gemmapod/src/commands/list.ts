import { findLiveSupervisor } from "../lib/discovery.js";
import { SupervisorClient } from "../lib/supervisorClient.js";

export async function listCommand(): Promise<void> {
  const disc = await findLiveSupervisor();
  if (!disc) {
    console.log("no supervisor running.");
    return;
  }
  const client = new SupervisorClient(disc);
  const pods = await client.listPods();
  if (pods.length === 0) {
    console.log(`supervisor running (pid ${disc.pid}, port ${disc.port}) — 0 pods`);
    return;
  }
  console.log(`supervisor pid=${disc.pid}  port=${disc.port}  pods=${pods.length}`);
  console.log("");
  console.log("  STATUS     POD ID                 MODEL                  PEERS");
  for (const p of pods) {
    const badge =
      p.status === "running" ? "●" :
      p.status === "error" ? "✕" : "○";
    console.log(`  ${badge} ${p.status.padEnd(8)} ${p.id.padEnd(22)} ${p.model.padEnd(22)} ${p.peers}`);
  }
}
