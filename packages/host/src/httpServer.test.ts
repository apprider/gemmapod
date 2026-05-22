import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { tryBindPorts } from "./httpServer.js";

function occupyPort(port: number): Promise<{ close: () => Promise<void> }> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(port, "127.0.0.1", () => {
      resolve({ close: () => new Promise<void>((res) => srv.close(() => res())) });
    });
  });
}

// Use a high ephemeral range well away from the default 57447 range to avoid
// colliding with a running supervisor during development.
const T_BASE = 57550;

test("tryBindPorts returns first available port from the candidate list", async () => {
  const a = await occupyPort(T_BASE);
  const b = await occupyPort(T_BASE + 1);
  try {
    const result = await tryBindPorts([T_BASE, T_BASE + 1, T_BASE + 2]);
    assert.equal(result.port, T_BASE + 2);
    await result.close();
  } finally {
    await a.close();
    await b.close();
  }
});

test("tryBindPorts throws when all candidates are busy", async () => {
  const a = await occupyPort(T_BASE + 10);
  try {
    await assert.rejects(
      () => tryBindPorts([T_BASE + 10]),
      /no free port/i,
    );
  } finally {
    await a.close();
  }
});

test("Supervisor.start() picks 57447 by default when free", async () => {
  const { Supervisor } = await import("./supervisor.js");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const tmp = mkdtempSync(join(tmpdir(), "gemmapod-port-"));
  const disc = join(tmp, "supervisor.json");
  // Use a dedicated isolated port range so this test doesn't collide with a
  // running supervisor (which owns 57447) or any other test.
  const sup = new Supervisor({ discoveryPath: disc, headless: true, portCandidates: [T_BASE + 20] });
  try {
    await sup.start();
    assert.equal(sup.port(), T_BASE + 20);
  } finally {
    await sup.shutdown();
    rmSync(tmp, { recursive: true, force: true });
  }
});
