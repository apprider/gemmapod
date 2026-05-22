import { test } from "node:test";
import assert from "node:assert/strict";
import { createShutdownController } from "./shutdownController.js";

test("first trigger calls onGraceful; second trigger within window calls onForce", async () => {
  let graceful = 0;
  let forced = 0;
  const ctrl = createShutdownController({
    drainTimeoutMs: 3000,
    onGraceful: async () => { graceful++; await new Promise(r => setTimeout(r, 50)); },
    onForce: () => { forced++; },
    log: () => {},
  });
  ctrl.trigger("SIGINT");
  ctrl.trigger("SIGINT");
  await new Promise(r => setTimeout(r, 100));
  assert.equal(graceful, 1);
  assert.equal(forced, 1);
});

test("single trigger completes gracefully and prints goodbye", async () => {
  const logs: string[] = [];
  let graceful = 0;
  const ctrl = createShutdownController({
    drainTimeoutMs: 3000,
    onGraceful: async () => { graceful++; },
    onForce: () => { throw new Error("should not force"); },
    log: (line) => logs.push(line),
  });
  await ctrl.trigger("SIGINT");
  assert.equal(graceful, 1);
  assert.ok(logs.some(l => l.includes("Ctrl+C again to quit")), `logs: ${logs.join(" | ")}`);
  assert.ok(logs.some(l => l.includes("gemmapod stopped")), `logs: ${logs.join(" | ")}`);
});

test("draining respects timeout", async () => {
  let resolved = false;
  let forceCalled = false;
  const ctrl = createShutdownController({
    drainTimeoutMs: 50,
    onGraceful: async () => { await new Promise(r => setTimeout(r, 500)); resolved = true; },
    onForce: () => { forceCalled = true; },
    log: () => {},
  });
  const start = Date.now();
  await ctrl.trigger("SIGINT");
  const elapsed = Date.now() - start;
  assert.ok(elapsed < 200, `elapsed=${elapsed}`);
  assert.equal(resolved, false);
  assert.equal(forceCalled, true);
});
