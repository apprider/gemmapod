import { findLiveHost } from "../lib/discovery.js";
import { HostClient } from "../lib/hostClient.js";

export async function listCommand(): Promise<void> {
  const disc = await findLiveHost();
  if (!disc) {
    console.log("no host running.");
    return;
  }
  const client = new HostClient(disc);
  const pods = await client.listPods();
  if (pods.length === 0) {
    console.log(`host running (pid ${disc.pid}, port ${disc.port}) — 0 pods`);
    return;
  }
  console.log(`host pid=${disc.pid}  port=${disc.port}  pods=${pods.length}`);
  console.log("");
  console.log("  STATUS     POD ID                 MODEL                  PEERS");
  for (const p of pods) {
    const badge =
      p.status === "running" ? "●" :
      p.status === "error" ? "✕" : "○";
    console.log(`  ${badge} ${p.status.padEnd(8)} ${p.id.padEnd(22)} ${p.model.padEnd(22)} ${p.peers}`);
  }
}
