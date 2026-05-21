import { test } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import { ConversationStore } from "./conversationStore.js";

function withTempDb(fn: (path: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "gemmapod-store-"));
  const path = join(dir, "test.sqlite");
  try { fn(path); } finally { rmSync(dir, { recursive: true, force: true }); }
}

test("partitions conversations by (podId, peerId)", () => {
  withTempDb((path) => {
    const store = new ConversationStore(path);
    const now = Date.now();
    store.set("podA", "peerX", { messages: [{ role: "user", content: "from A->X" }], updatedAt: now });
    store.set("podB", "peerX", { messages: [{ role: "user", content: "from B->X" }], updatedAt: now });
    store.set("podA", "peerY", { messages: [{ role: "user", content: "from A->Y" }], updatedAt: now });

    assert.equal(store.get("podA", "peerX")?.messages[0]!.content, "from A->X");
    assert.equal(store.get("podB", "peerX")?.messages[0]!.content, "from B->X");
    assert.equal(store.get("podA", "peerY")?.messages[0]!.content, "from A->Y");
    assert.equal(store.get("podB", "peerY"), undefined);
  });
});

test("listByPod returns only the requested pod's conversations", () => {
  withTempDb((path) => {
    const store = new ConversationStore(path);
    const now = Date.now();
    store.set("podA", "peerX", { messages: [{ role: "user", content: "ax" }], updatedAt: now });
    store.set("podA", "peerY", { messages: [{ role: "user", content: "ay" }], updatedAt: now });
    store.set("podB", "peerX", { messages: [{ role: "user", content: "bx" }], updatedAt: now });

    const rows = store.listByPod("podA");
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.map(r => r.peerId).sort(), ["peerX", "peerY"]);
  });
});
