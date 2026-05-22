import { test } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { Supervisor } from "./supervisor.js";

function writePod(baseDir: string, id: string): string {
  const dir = join(baseDir, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "pod.toml"), `
name = "${id}"
model = "gemma4:e4b"
system_prompt = "you are ${id}"
[transport.webrtc]
signal_url = "ws://localhost:0/signal"
pod_id = "${id}"
`);
  return dir;
}

test("two pods registered, /api/v1/pods returns both, removal works", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "gemmapod-it-"));
  const discPath = join(tmp, "supervisor.json");
  process.env.GEMMAPOD_ORIGIN_DB = join(tmp, "test.sqlite");
  const sup = new Supervisor({ discoveryPath: discPath, headless: true });
  try {
    await sup.start();
    const dirA = writePod(tmp, "podA");
    const dirB = writePod(tmp, "podB");
    await sup.addPodFromDir(dirA);
    await sup.addPodFromDir(dirB);

    const port = sup.port();
    const tokenRes = await fetch(`http://127.0.0.1:${port}/auth`);
    const { token } = (await tokenRes.json()) as { token: string };
    const headers = { "X-Gemmapod-Token": token };

    const list = (await (await fetch(`http://127.0.0.1:${port}/api/v1/pods`, { headers })).json()) as { pods: Array<{ id: string }> };
    assert.equal(list.pods.length, 2);
    assert.deepEqual(list.pods.map(p => p.id).sort(), ["podA", "podB"]);

    await fetch(`http://127.0.0.1:${port}/api/v1/pods/podA/stop`, { method: "POST", headers });
    const after = (await (await fetch(`http://127.0.0.1:${port}/api/v1/pods`, { headers })).json()) as { pods: Array<{ id: string }> };
    assert.equal(after.pods.length, 1);
    assert.equal(after.pods[0]!.id, "podB");
  } finally {
    await sup.shutdown();
    rmSync(tmp, { recursive: true, force: true });
    delete process.env.GEMMAPOD_ORIGIN_DB;
  }
});
