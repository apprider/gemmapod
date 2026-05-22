import { test } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { acquireDiscovery, readDiscovery, releaseDiscovery } from "./discovery.js";

function tempPath(): { dir: string; file: string } {
  const dir = mkdtempSync(join(tmpdir(), "gemmapod-disc-"));
  return { dir, file: join(dir, "supervisor.json") };
}

test("acquireDiscovery O_EXCL creates the file; second call fails", () => {
  const { dir, file } = tempPath();
  try {
    const a = acquireDiscovery({ path: file, pid: 1000, port: 8000, version: "0.4.0" });
    assert.ok(a);
    assert.throws(() =>
      acquireDiscovery({ path: file, pid: 1001, port: 8001, version: "0.4.0" }),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("readDiscovery returns parsed contents", () => {
  const { dir, file } = tempPath();
  try {
    acquireDiscovery({ path: file, pid: 1234, port: 5555, version: "0.4.0" });
    const d = readDiscovery(file);
    assert.equal(d?.pid, 1234);
    assert.equal(d?.port, 5555);
    assert.equal(d?.version, "0.4.0");
    assert.equal(d?.token.length, 64);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("releaseDiscovery deletes the file", () => {
  const { dir, file } = tempPath();
  try {
    acquireDiscovery({ path: file, pid: 1234, port: 5555, version: "0.4.0" });
    releaseDiscovery(file);
    assert.equal(readDiscovery(file), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
