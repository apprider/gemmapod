import { findLiveSupervisor } from "../lib/discovery.js";
import { SupervisorClient } from "../lib/supervisorClient.js";

interface Row {
  label: string;
  ok: boolean;
  detail: string;
}

export async function doctorCommand(): Promise<void> {
  const rows: Row[] = [];
  const disc = await findLiveSupervisor();
  if (!disc) {
    rows.push({ label: "Supervisor", ok: false, detail: "not running" });
    rows.push({ label: "Discovery file", ok: false, detail: "absent" });
    rows.push({ label: "Ollama", ok: false, detail: "not probed (supervisor down)" });
    rows.push({ label: "Signal broker", ok: false, detail: "not probed (supervisor down)" });
    print(rows);
    process.exitCode = 1;
    return;
  }

  rows.push({ label: "Supervisor", ok: true, detail: `running (pid ${disc.pid}, port ${disc.port})` });
  rows.push({ label: "Discovery file", ok: true, detail: "~/.gemmapod/supervisor.json" });

  const client = new SupervisorClient(disc);

  try {
    const r = await fetch(`http://127.0.0.1:${disc.port}/api/v1/ollama`, {
      headers: { "X-Gemmapod-Token": disc.token },
      signal: AbortSignal.timeout(3000),
    });
    const data = (await r.json()) as { url: string; connected: boolean; models: string[] };
    rows.push({
      label: "Ollama",
      ok: data.connected,
      detail: data.connected ? `${data.url} (${data.models.length} models)` : `${data.url} not reachable`,
    });
  } catch (e) {
    rows.push({ label: "Ollama", ok: false, detail: (e as Error).message });
  }

  const pods = await client.listPods().catch(() => []);
  const signalUrl = pods[0]?.signalUrl ?? "https://signal.gemmapod.com";
  const httpsUrl = signalUrl.replace(/^wss?:\/\//, (m) => (m === "wss://" ? "https://" : "http://"));
  try {
    const t0 = Date.now();
    const r = await fetch(httpsUrl, { method: "HEAD", signal: AbortSignal.timeout(3000) });
    const ms = Date.now() - t0;
    rows.push({
      label: "Signal broker",
      ok: r.status < 500,
      detail: `${signalUrl} (${r.status}, ${ms}ms)`,
    });
  } catch (e) {
    rows.push({ label: "Signal broker", ok: false, detail: `${signalUrl} ${(e as Error).message}` });
  }

  rows.push({
    label: "Pods",
    ok: true,
    detail: `${pods.length} registered, ${pods.filter((p) => p.status === "running").length} running`,
  });

  print(rows);
  if (rows.some((r) => !r.ok)) process.exitCode = 1;
}

function print(rows: Row[]): void {
  const labelW = Math.max(...rows.map((r) => r.label.length));
  for (const row of rows) {
    const mark = row.ok ? "\x1b[32m✓\x1b[0m" : "\x1b[31m✗\x1b[0m";
    console.log(`${mark}  ${row.label.padEnd(labelW)}  ${row.detail}`);
  }
}
