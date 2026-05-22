import { test } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { Supervisor } from "./supervisor.js";

function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const srv: Server = createServer();
    srv.once("error", () => resolve(false));
    srv.listen(port, "127.0.0.1", () => {
      srv.close(() => resolve(true));
    });
  });
}

test("nice-guest cleanup: shutdown leaves no port bound and no discovery file", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "gemmapod-shutdown-"));
  const disc = join(tmp, "supervisor.json");
  // Use an explicit free port range to avoid colliding with a running dev supervisor on 57447.
  const sup = new Supervisor({ discoveryPath: disc, headless: true, portCandidates: [57560, 57561, 57562] });
  try {
    await sup.start();
    const port = sup.port();
    assert.equal(existsSync(disc), true, "discovery file should exist while running");
    await sup.shutdown();
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(await portFree(port), true, `port ${port} should be released after shutdown`);
    assert.equal(existsSync(disc), false, "discovery file should be removed after shutdown");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
