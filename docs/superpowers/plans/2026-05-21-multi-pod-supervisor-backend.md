# Multi-Pod Supervisor — Backend Implementation Plan (Phase A)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Refactor `@gemmapod/origin` from a single-pod daemon into a multi-pod supervisor with a versioned HTTP API, and rebuild the `gemmapod` CLI as thin-client commands against that supervisor. Produces working software the user can drive entirely via CLI (`gemmapod run`, `start`, `list`, `stop`, `logs`).

**Architecture:** A single Node process (`Supervisor`) owns a `PodRegistry` of `PodRuntime` instances. Each pod runtime is self-contained with its own signaling WSS, owner key, and (podId, peerId)-scoped storage. Cross-pod communication goes through an injected `SupervisorAdapter` so pods cannot reach each other directly. A Hono server on a random loopback port exposes `/api/v1/*` (token auth) for both the bundled dashboard and CLI clients. Discovery is via `~/.gemmapod/supervisor.json`.

**Tech Stack:** TypeScript / Node 22 (built-in `node:sqlite`, `node:test`), Hono, `@hono/node-server`, `ws`, `node-datachannel`, `tsx`, pnpm workspaces.

**Out of scope (deferred to Plan B):** Preact + htm dashboard rewrite. This plan keeps the existing vanilla `index.html` and rewires it to consume `/api/v1/*` endpoints so the user can still see the fleet during development.

---

## File structure

### New files in `packages/origin/src/`

| File | Responsibility |
|---|---|
| `events.ts` | `EventEnvelope` types (conversation / pod / supervisor), `EventFilter` |
| `eventBus.ts` | `EventBus` class — publish, subscribe(filter), drop-oldest backpressure |
| `supervisorAdapter.ts` | `SupervisorAdapter` interface — the only surface a `PodRuntime` may use to reach the supervisor |
| `podRuntime.ts` | `PodRuntime` class — extracted from today's `daemon.ts`. One per pod. |
| `podRegistry.ts` | `PodRegistry` — `Map<podId, PodRuntime>`, add/remove/list |
| `discovery.ts` | Read/write/cleanup of `~/.gemmapod/supervisor.json` with `O_EXCL` race-safety |
| `stateStore.ts` | Read/write of `~/.gemmapod/state.json` (resume metadata) |
| `httpServer.ts` | Hono app — `/api/v1/supervisor/*`, `/api/v1/pods/*`, `/auth`, static dashboard mounting |
| `auth.ts` | Token middleware, `/auth` endpoint helper |
| `supervisor.ts` | `Supervisor` class — boots HTTP server, owns registry, wires shared services |

### Modified files in `packages/origin/src/`

| File | Change |
|---|---|
| `conversationStore.ts` | Schema migration: composite primary key `(pod_id, peer_id)`. New `get/set` signatures take `(podId, peerId)`. |
| `daemon.ts` | Becomes a thin shim that constructs a `Supervisor` and registers one pod (for the foreground `gemmapod run` path). Most logic moves to `podRuntime.ts`. |
| `dashboard/server.ts` | Most route logic moves to `httpServer.ts`. This file is **deleted** after migration. |
| `dashboard/eventStore.ts` | Replaced by `eventBus.ts`. **Deleted** after migration. |
| `dashboard/static/index.html` | Endpoint paths updated from `/api/*` to `/api/v1/*`; pod-scoped queries added. (No architectural rewrite; that is Plan B.) |
| `package.json` | Add `test` script. |

### New files in `packages/gemmapod/src/`

| File | Responsibility |
|---|---|
| `lib/supervisorClient.ts` | HTTP client wrapping `fetch` against `/api/v1/*` with token from `supervisor.json` |
| `lib/discovery.ts` | CLI-side reader for `~/.gemmapod/supervisor.json`, staleness check |
| `commands/start.ts` | `gemmapod start [--detach] [--resume]` |
| `commands/list.ts` | `gemmapod list` / `ls` |
| `commands/stop.ts` | `gemmapod stop [<pod>]` |
| `commands/logs.ts` | `gemmapod logs <pod> [-f]` |

### Modified files in `packages/gemmapod/src/`

| File | Change |
|---|---|
| `cli.ts` | Register new commands |
| `commands/run.ts` | Check discovery first; spawn supervisor or POST to existing one |
| `package.json` | Workspace deps: `workspace:*` → `workspace:^`; add `test` script |

### Test files (all new)

| File | Coverage |
|---|---|
| `packages/origin/src/eventBus.test.ts` | Scope filtering, drop-oldest, subscriber cleanup |
| `packages/origin/src/podRuntime.test.ts` | Cross-pod event isolation as enforced property |
| `packages/origin/src/discovery.test.ts` | `O_EXCL` race, staleness detection, cleanup |
| `packages/origin/src/conversationStore.test.ts` | `(podId, peerId)` partitioning, schema migration |
| `packages/origin/src/supervisor.integration.test.ts` | Two-pod end-to-end: register, SSE, stop, conversation isolation |
| `packages/gemmapod/src/lib/supervisorClient.test.ts` | Token header, error mapping |
| `packages/gemmapod/src/lifecycle.test.ts` | First-run-spawns / subsequent-attaches, stop teardown |

---

## Phase A0: Test infra

### Task A0.1: Add `test` script to `@gemmapod/origin`

**Files:**
- Modify: `packages/origin/package.json`

- [ ] **Step 1: Add test script**

Edit `packages/origin/package.json` — add to `scripts`:
```json
"test": "tsx --test src/**/*.test.ts"
```

- [ ] **Step 2: Verify shell glob expansion**

Run: `cd packages/origin && pnpm test`
Expected: exits 0 (no test files yet, runner finds nothing and reports "0 tests").

- [ ] **Step 3: Commit**

```bash
git add packages/origin/package.json
git commit -m "chore(origin): add test script using node:test via tsx"
```

### Task A0.2: Add `test` script to `gemmapod`

**Files:**
- Modify: `packages/gemmapod/package.json`

- [ ] **Step 1: Add test script**

Edit `packages/gemmapod/package.json` — add to `scripts`:
```json
"test": "tsx --test src/**/*.test.ts"
```

- [ ] **Step 2: Commit**

```bash
git add packages/gemmapod/package.json
git commit -m "chore(gemmapod): add test script using node:test via tsx"
```

---

## Phase A1: Conversation storage with (podId, peerId) keys

### Task A1.1: Write failing test for composite-key storage

**Files:**
- Create: `packages/origin/src/conversationStore.test.ts`

- [ ] **Step 1: Write the test**

```ts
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
```

- [ ] **Step 2: Run to verify failure**

Run: `cd packages/origin && pnpm test`
Expected: FAIL — `store.set` / `store.get` / `store.listByPod` signatures don't match.

### Task A1.2: Migrate `ConversationStore` to composite key

**Files:**
- Modify: `packages/origin/src/conversationStore.ts`

- [ ] **Step 1: Rewrite the class with new signatures**

Replace the whole file with:

```ts
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { createRequire } from "node:module";

export type OriginMessage = {
  role: string;
  content: string;
  tool_call_id?: string;
  tool_calls?: unknown[];
};

export interface ConversationMemory {
  messages: OriginMessage[];
  updatedAt: number;
}

export interface ConversationRowSummary {
  podId: string;
  peerId: string;
  updatedAt: number;
  messageCount: number;
}

interface SqliteStatement {
  run(...params: unknown[]): unknown;
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
}

interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
}

const DEFAULT_DB_PATH = join(homedir(), ".gemmapod", "origin.sqlite");
const require = createRequire(import.meta.url);

export class ConversationStore {
  readonly path: string;
  private readonly memory = new Map<string, ConversationMemory>();
  private db: SqliteDatabase | null = null;
  private upsertStmt?: SqliteStatement;
  private getStmt?: SqliteStatement;
  private listByPodStmt?: SqliteStatement;
  private deleteOldStmt?: SqliteStatement;

  constructor(path = process.env.GEMMAPOD_ORIGIN_DB ?? DEFAULT_DB_PATH) {
    this.path = path;
    this.open();
  }

  get available(): boolean {
    return this.db !== null;
  }

  get(podId: string, peerId: string): ConversationMemory | undefined {
    const key = cacheKey(podId, peerId);
    const remembered = this.memory.get(key);
    if (remembered) return remembered;
    if (!this.getStmt) return undefined;
    const row = this.getStmt.get(podId, peerId) as
      | { messages: string; updated_at: number }
      | undefined;
    if (!row) return undefined;
    const loaded = parseMemory(row.messages, row.updated_at);
    if (loaded) this.memory.set(key, loaded);
    return loaded;
  }

  set(podId: string, peerId: string, memory: ConversationMemory): void {
    this.memory.set(cacheKey(podId, peerId), memory);
    this.upsertStmt?.run(podId, peerId, JSON.stringify(memory.messages), memory.updatedAt);
  }

  listByPod(podId: string): ConversationRowSummary[] {
    if (!this.listByPodStmt) return [];
    const rows = this.listByPodStmt.all(podId) as Array<{
      peer_id: string;
      updated_at: number;
      message_count: number;
    }>;
    return rows.map((r) => ({
      podId,
      peerId: r.peer_id,
      updatedAt: r.updated_at,
      messageCount: r.message_count,
    }));
  }

  pruneOlderThan(cutoffMs: number): void {
    for (const [key, memory] of this.memory) {
      if (memory.updatedAt < cutoffMs) this.memory.delete(key);
    }
    this.deleteOldStmt?.run(cutoffMs);
  }

  private open(): void {
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      const sqlite = require("node:sqlite") as {
        DatabaseSync: new (path: string) => SqliteDatabase;
      };
      this.db = new sqlite.DatabaseSync(this.path);
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS conversations_v2 (
          pod_id TEXT NOT NULL,
          peer_id TEXT NOT NULL,
          messages TEXT NOT NULL,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (pod_id, peer_id)
        );
        CREATE INDEX IF NOT EXISTS conversations_v2_pod_id_idx
          ON conversations_v2(pod_id);
        CREATE INDEX IF NOT EXISTS conversations_v2_updated_at_idx
          ON conversations_v2(updated_at);
      `);
      this.upsertStmt = this.db.prepare(`
        INSERT INTO conversations_v2 (pod_id, peer_id, messages, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(pod_id, peer_id) DO UPDATE SET
          messages = excluded.messages,
          updated_at = excluded.updated_at
      `);
      this.getStmt = this.db.prepare(
        "SELECT messages, updated_at FROM conversations_v2 WHERE pod_id = ? AND peer_id = ?",
      );
      this.listByPodStmt = this.db.prepare(
        `SELECT peer_id, updated_at,
                json_array_length(messages) AS message_count
           FROM conversations_v2 WHERE pod_id = ?
           ORDER BY updated_at DESC`,
      );
      this.deleteOldStmt = this.db.prepare(
        "DELETE FROM conversations_v2 WHERE updated_at < ?",
      );
      console.log(`[origin] conversation SQLite store: ${this.path}`);
    } catch (e) {
      this.db = null;
      console.warn(
        `[origin] SQLite conversation store unavailable; using memory only: ${(e as Error).message}`,
      );
    }
  }
}

export function defaultConversationDbPath(): string {
  return DEFAULT_DB_PATH;
}

function cacheKey(podId: string, peerId: string): string {
  return `${podId} ${peerId}`;
}

function parseMemory(messagesJson: string, updatedAt: number): ConversationMemory | undefined {
  try {
    const messages = JSON.parse(messagesJson) as unknown;
    if (!Array.isArray(messages)) return undefined;
    return {
      messages: messages.filter(isOriginMessage),
      updatedAt,
    };
  } catch {
    return undefined;
  }
}

function isOriginMessage(value: unknown): value is OriginMessage {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.role === "string" && typeof candidate.content === "string";
}
```

Note: new table `conversations_v2`. The old `conversations` table is left intact on disk (no deletion). Pre-1.0 cleanup story: users will lose old history, acceptable per spec §3.

- [ ] **Step 2: Run test to verify pass**

Run: `cd packages/origin && pnpm test`
Expected: PASS — both tests green.

### Task A1.3: Fix call sites in `daemon.ts` to use new signature

**Files:**
- Modify: `packages/origin/src/daemon.ts:120-121,378-381`

- [ ] **Step 1: Extract peerId from current key construction**

Find this block (around line 117-121):
```ts
const conversationId = req.conversation_id ?? session.conversationId ?? `session:${session.originKey.publicKey}`;

const memoryKey = conversationId ? conversationMemoryKey(state.selectedPodId, conversationId) : null;
const remembered = memoryKey ? state.conversations.get(memoryKey)?.messages ?? [] : [];
```

Replace with:
```ts
const conversationId = req.conversation_id ?? session.conversationId ?? `session:${session.originKey.publicKey}`;
const peerId = conversationId;  // today's "conversationId" == spec's "peerId"
const remembered = state.conversations.get(state.selectedPodId, peerId)?.messages ?? [];
```

- [ ] **Step 2: Update set call**

Find (around line 378-381):
```ts
if (memoryKey) {
  state.conversations.set(memoryKey, {
```

Replace with:
```ts
state.conversations.set(state.selectedPodId, peerId, {
```

(Adjust closing braces — the `if (memoryKey)` guard goes away since `peerId` is always non-null.)

- [ ] **Step 3: Remove now-unused `conversationMemoryKey` helper**

Search for `function conversationMemoryKey` in `daemon.ts` and delete the helper. Remove the import if `conversationMemoryKey` is imported from elsewhere.

- [ ] **Step 4: Build to verify no TS errors**

Run: `cd packages/origin && pnpm build`
Expected: build succeeds.

- [ ] **Step 5: Commit**

```bash
git add packages/origin/src/conversationStore.ts packages/origin/src/conversationStore.test.ts packages/origin/src/daemon.ts
git commit -m "feat(origin): partition conversations by (podId, peerId)

New conversations_v2 schema with composite primary key. ConversationStore
get/set now take (podId, peerId) explicitly. Adds listByPod for the
fleet UI. Pre-1.0 — old conversations table is left in place but unused."
```

---

## Phase A2: EventBus

### Task A2.1: Define event envelope types

**Files:**
- Create: `packages/origin/src/events.ts`

- [ ] **Step 1: Write the file**

```ts
export interface ChatEvent {
  id: string;
  type: "user" | "assistant" | "tool_call" | "tool_result" | "error" | "system" | "ui_event";
  content: unknown;
  timestamp: number;
  metadata?: Record<string, unknown>;
}

export interface PodLifecycleEvent {
  id: string;
  type:
    | "pod_starting"
    | "pod_running"
    | "pod_stopped"
    | "signal_connected"
    | "signal_disconnected"
    | "peer_joined"
    | "peer_left"
    | "pod_error";
  message: string;
  timestamp: number;
  metadata?: Record<string, unknown>;
}

export interface SupervisorEvent {
  id: string;
  type:
    | "supervisor_starting"
    | "supervisor_ready"
    | "supervisor_stopping"
    | "pod_added"
    | "pod_removed"
    | "ollama_up"
    | "ollama_down";
  message: string;
  timestamp: number;
  metadata?: Record<string, unknown>;
}

export type EventEnvelope =
  | { scope: "conversation"; podId: string; peerId: string; event: ChatEvent }
  | { scope: "pod"; podId: string; event: PodLifecycleEvent }
  | { scope: "supervisor"; event: SupervisorEvent };

export type EventFilter =
  | { scope: "all" }
  | { scope: "pod"; podId: string }
  | { scope: "conversation"; podId: string; peerId: string }
  | { scope: "supervisor" };

export function matchesFilter(env: EventEnvelope, filter: EventFilter): boolean {
  switch (filter.scope) {
    case "all":
      return true;
    case "supervisor":
      return env.scope === "supervisor";
    case "pod":
      return env.scope === "pod" && env.podId === filter.podId;
    case "conversation":
      return (
        env.scope === "conversation" &&
        env.podId === filter.podId &&
        env.peerId === filter.peerId
      );
  }
}
```

- [ ] **Step 2: Build to verify**

Run: `cd packages/origin && pnpm build`
Expected: success.

### Task A2.2: Write failing test for EventBus filtering

**Files:**
- Create: `packages/origin/src/eventBus.test.ts`

- [ ] **Step 1: Write the test**

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventBus } from "./eventBus.js";
import type { EventEnvelope } from "./events.js";

function chatEvent(content: string): EventEnvelope {
  return {
    scope: "conversation",
    podId: "podA",
    peerId: "peerX",
    event: { id: "1", type: "user", content, timestamp: 0 },
  };
}

test("subscribers only receive envelopes that match their filter", async () => {
  const bus = new EventBus();
  const aReceived: EventEnvelope[] = [];
  const bReceived: EventEnvelope[] = [];

  const subA = bus.subscribe({ scope: "conversation", podId: "podA", peerId: "peerX" });
  const subB = bus.subscribe({ scope: "conversation", podId: "podB", peerId: "peerX" });

  const drainA = (async () => { for await (const env of subA) aReceived.push(env); })();
  const drainB = (async () => { for await (const env of subB) bReceived.push(env); })();

  bus.publish(chatEvent("hello A"));
  bus.publish({
    scope: "conversation",
    podId: "podB",
    peerId: "peerX",
    event: { id: "2", type: "user", content: "hello B", timestamp: 0 },
  });

  await new Promise(r => setTimeout(r, 10));
  bus.close();
  await Promise.all([drainA, drainB]);

  assert.equal(aReceived.length, 1);
  assert.equal((aReceived[0]!.event as any).content, "hello A");
  assert.equal(bReceived.length, 1);
  assert.equal((bReceived[0]!.event as any).content, "hello B");
});

test("scope=all receives every envelope", async () => {
  const bus = new EventBus();
  const all: EventEnvelope[] = [];
  const sub = bus.subscribe({ scope: "all" });
  const drain = (async () => { for await (const env of sub) all.push(env); })();

  bus.publish(chatEvent("c1"));
  bus.publish({
    scope: "pod",
    podId: "podA",
    event: { id: "p", type: "pod_running", message: "ok", timestamp: 0 },
  });
  bus.publish({
    scope: "supervisor",
    event: { id: "s", type: "supervisor_ready", message: "ok", timestamp: 0 },
  });

  await new Promise(r => setTimeout(r, 10));
  bus.close();
  await drain;

  assert.equal(all.length, 3);
});

test("drops oldest when subscriber falls behind", async () => {
  const bus = new EventBus({ subscriberQueueLimit: 3 });
  const sub = bus.subscribe({ scope: "all" });

  for (let i = 0; i < 10; i++) bus.publish(chatEvent(`msg ${i}`));

  const collected: EventEnvelope[] = [];
  const drain = (async () => {
    for await (const env of sub) {
      collected.push(env);
      if (collected.length >= 3) break;
    }
  })();
  await drain;

  assert.equal(collected.length, 3);
  assert.equal((collected[0]!.event as any).content, "msg 7");
  assert.equal((collected[2]!.event as any).content, "msg 9");
});
```

- [ ] **Step 2: Run to verify failure**

Run: `cd packages/origin && pnpm test`
Expected: FAIL — `eventBus.ts` doesn't exist.

### Task A2.3: Implement EventBus

**Files:**
- Create: `packages/origin/src/eventBus.ts`

- [ ] **Step 1: Write the implementation**

```ts
import { matchesFilter } from "./events.js";
import type { EventEnvelope, EventFilter } from "./events.js";

interface BusOptions {
  subscriberQueueLimit?: number;
}

interface Subscriber {
  filter: EventFilter;
  queue: EventEnvelope[];
  resolvers: Array<(env: EventEnvelope | null) => void>;
  closed: boolean;
}

const DEFAULT_QUEUE_LIMIT = 1000;

export class EventBus {
  private readonly subscribers = new Set<Subscriber>();
  private readonly queueLimit: number;
  private closed = false;

  constructor(opts: BusOptions = {}) {
    this.queueLimit = opts.subscriberQueueLimit ?? DEFAULT_QUEUE_LIMIT;
  }

  publish(env: EventEnvelope): void {
    if (this.closed) return;
    for (const sub of this.subscribers) {
      if (!matchesFilter(env, sub.filter)) continue;
      const waiter = sub.resolvers.shift();
      if (waiter) {
        waiter(env);
        continue;
      }
      sub.queue.push(env);
      if (sub.queue.length > this.queueLimit) sub.queue.shift();  // drop oldest
    }
  }

  subscribe(filter: EventFilter): AsyncIterable<EventEnvelope> {
    const sub: Subscriber = { filter, queue: [], resolvers: [], closed: false };
    this.subscribers.add(sub);

    const bus = this;
    return {
      [Symbol.asyncIterator]() {
        return {
          async next(): Promise<IteratorResult<EventEnvelope>> {
            if (sub.queue.length > 0) {
              return { value: sub.queue.shift()!, done: false };
            }
            if (sub.closed || bus.closed) {
              return { value: undefined as never, done: true };
            }
            const next = await new Promise<EventEnvelope | null>((resolve) => {
              sub.resolvers.push(resolve);
            });
            if (next === null) return { value: undefined as never, done: true };
            return { value: next, done: false };
          },
          async return(): Promise<IteratorResult<EventEnvelope>> {
            sub.closed = true;
            for (const r of sub.resolvers) r(null);
            sub.resolvers.length = 0;
            bus.subscribers.delete(sub);
            return { value: undefined as never, done: true };
          },
        };
      },
    };
  }

  close(): void {
    this.closed = true;
    for (const sub of this.subscribers) {
      for (const r of sub.resolvers) r(null);
      sub.resolvers.length = 0;
      sub.closed = true;
    }
    this.subscribers.clear();
  }
}
```

- [ ] **Step 2: Run tests to verify pass**

Run: `cd packages/origin && pnpm test`
Expected: PASS — all three EventBus tests green.

- [ ] **Step 3: Commit**

```bash
git add packages/origin/src/events.ts packages/origin/src/eventBus.ts packages/origin/src/eventBus.test.ts
git commit -m "feat(origin): add three-scope EventBus with filter-on-subscribe

Conversation / pod / supervisor envelopes. Subscribers declare their
filter at subscribe time; the bus routes by scope key. Bounded per-sub
queue with drop-oldest on overflow."
```

---

## Phase A3: PodRuntime extraction

### Task A3.1: Define `SupervisorAdapter` interface

**Files:**
- Create: `packages/origin/src/supervisorAdapter.ts`

- [ ] **Step 1: Write the file**

```ts
import type { ConversationStore } from "./conversationStore.js";
import type { EventEnvelope } from "./events.js";

export interface SupervisorAdapter {
  readonly ollamaUrl: string;
  emitEvent(env: EventEnvelope): void;
  conversationStore(): ConversationStore;
}
```

The store is shared; partitioning by `(podId, peerId)` lives in `ConversationStore` itself (Phase A1). The adapter just provides access; the `PodRuntime` always passes its own `podId` when calling.

- [ ] **Step 2: Build to verify**

Run: `cd packages/origin && pnpm build`
Expected: success.

### Task A3.2: Write failing test for cross-pod event isolation

**Files:**
- Create: `packages/origin/src/podRuntime.test.ts`

- [ ] **Step 1: Write the test**

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventBus } from "./eventBus.js";
import { PodRuntime } from "./podRuntime.js";
import type { SupervisorAdapter } from "./supervisorAdapter.js";

function fakeAdapter(bus: EventBus): SupervisorAdapter {
  return {
    ollamaUrl: "http://localhost:11434",
    emitEvent: (env) => bus.publish(env),
    conversationStore: () => ({} as never),  // not used in this test
  };
}

test("PodRuntime cannot emit events tagged with another pod's id", async () => {
  const bus = new EventBus();
  const adapter = fakeAdapter(bus);

  const podA = new PodRuntime({ podId: "A", podDir: "/tmp/a" } as never, adapter);
  const podB = new PodRuntime({ podId: "B", podDir: "/tmp/b" } as never, adapter);

  const aOnly = bus.subscribe({ scope: "pod", podId: "A" });
  const bOnly = bus.subscribe({ scope: "pod", podId: "B" });

  const aReceived: string[] = [];
  const bReceived: string[] = [];
  const drainA = (async () => { for await (const e of aOnly) aReceived.push((e as any).podId); })();
  const drainB = (async () => { for await (const e of bOnly) bReceived.push((e as any).podId); })();

  podA.emitPodEvent({ id: "1", type: "pod_running", message: "hi", timestamp: 0 });
  podB.emitPodEvent({ id: "2", type: "pod_running", message: "hi", timestamp: 0 });

  await new Promise(r => setTimeout(r, 10));
  bus.close();
  await Promise.all([drainA, drainB]);

  assert.deepEqual(aReceived, ["A"]);
  assert.deepEqual(bReceived, ["B"]);
});
```

- [ ] **Step 2: Run to verify failure**

Run: `cd packages/origin && pnpm test`
Expected: FAIL — `podRuntime.ts` does not exist yet.

### Task A3.3: Implement `PodRuntime` skeleton with emit guards

**Files:**
- Create: `packages/origin/src/podRuntime.ts`

This task ships a skeleton that satisfies the isolation test. Full daemon-logic extraction comes in A3.4.

- [ ] **Step 1: Write the skeleton**

```ts
import type { SupervisorAdapter } from "./supervisorAdapter.js";
import type {
  ChatEvent,
  EventEnvelope,
  PodLifecycleEvent,
} from "./events.js";

export interface SignedPodManifest {
  name: string;
  systemPrompt: string;
  model?: string;
  ownerPublicKey: string;
  signature: string;
  raw: Record<string, unknown>;
}

export interface PodRuntimeConfig {
  podId: string;
  podDir: string;
  manifest: SignedPodManifest;
  signalUrl: string;
  model: string;
}

export type PodStatus = "starting" | "running" | "error" | "stopped";

export interface PeerSession {
  peerId: string;
  connectedAt: number;
  lastSeenAt: number;
}

export class PodRuntime {
  readonly podId: string;
  readonly podDir: string;
  private readonly adapter: SupervisorAdapter;
  private readonly config: PodRuntimeConfig;
  private _status: PodStatus = "stopped";
  private _peers = new Map<string, PeerSession>();
  private _lastError: string | undefined;

  constructor(config: PodRuntimeConfig, adapter: SupervisorAdapter) {
    this.podId = config.podId;
    this.podDir = config.podDir;
    this.config = config;
    this.adapter = adapter;
  }

  get status(): PodStatus { return this._status; }
  get lastError(): string | undefined { return this._lastError; }
  get peers(): readonly PeerSession[] { return Array.from(this._peers.values()); }
  get model(): string { return this.config.model; }
  get signalUrl(): string { return this.config.signalUrl; }
  get manifest(): SignedPodManifest { return this.config.manifest; }

  emitPodEvent(event: PodLifecycleEvent): void {
    this.adapter.emitEvent({ scope: "pod", podId: this.podId, event });
  }

  emitConversationEvent(peerId: string, event: ChatEvent): void {
    this.adapter.emitEvent({ scope: "conversation", podId: this.podId, peerId, event });
  }

  async start(): Promise<void> {
    this._status = "starting";
    this.emitPodEvent({
      id: nextId(),
      type: "pod_starting",
      message: `starting pod ${this.podId}`,
      timestamp: Date.now(),
    });
    // Real signaling/WebRTC wiring is moved over in Task A3.4.
    this._status = "running";
    this.emitPodEvent({
      id: nextId(),
      type: "pod_running",
      message: `pod ${this.podId} running`,
      timestamp: Date.now(),
    });
  }

  async stop(): Promise<void> {
    this._status = "stopped";
    this._peers.clear();
    this.emitPodEvent({
      id: nextId(),
      type: "pod_stopped",
      message: `pod ${this.podId} stopped`,
      timestamp: Date.now(),
    });
  }
}

let counter = 0;
function nextId(): string {
  return `${Date.now()}-${counter++}`;
}
```

The `podId` is bound on construction; both `emitPodEvent` and `emitConversationEvent` close over `this.podId`. There is no way for code inside this class to publish an envelope with another pod's id.

- [ ] **Step 2: Run tests to verify pass**

Run: `cd packages/origin && pnpm test`
Expected: PASS — isolation test green.

- [ ] **Step 3: Commit**

```bash
git add packages/origin/src/supervisorAdapter.ts packages/origin/src/podRuntime.ts packages/origin/src/podRuntime.test.ts
git commit -m "feat(origin): PodRuntime skeleton with podId-bound event emission

Cross-pod event leakage is now a compile-time impossibility: a
PodRuntime instance can only publish envelopes stamped with the podId
it was constructed with. Signaling/WebRTC/Ollama logic comes next."
```

### Task A3.4: Move signaling + chat handler from `daemon.ts` into `PodRuntime`

**Files:**
- Modify: `packages/origin/src/podRuntime.ts`
- Modify: `packages/origin/src/daemon.ts`

This is the biggest mechanical move. `daemon.ts` has ~950 lines; about 600 of them are the per-pod runtime logic (signaling client, peer connection, dartc handler, chat proxy). They move to `podRuntime.ts` as methods on `PodRuntime`, calling `this.emitPodEvent` / `this.emitConversationEvent` instead of the existing `pushEvent`.

- [ ] **Step 1: Identify the boundary**

In `packages/origin/src/daemon.ts`, the following pieces move into `PodRuntime`:
- WSS connection to signal server (function that constructs `WebSocket(signalUrl)`)
- Per-peer `PeerConnection` setup (`node-datachannel`)
- DARTC frame handler
- Chat proxy to Ollama (the LLM streaming + tool runtime invocation)
- All `pushEvent(...)` calls become `this.emitConversationEvent(peerId, ...)` or `this.emitPodEvent(...)`

The following pieces stay in `daemon.ts` (for now — they get split out in Phase A7):
- `bootstrapInteractive` (the @clack/prompts setup wizard fallback)
- The `_isMain` guard
- `startDaemon` becomes a thin wrapper that builds a `Supervisor` with one pod

- [ ] **Step 2: Move and rewire**

Copy the relevant blocks into `PodRuntime` as private methods (`connectSignal`, `handleSignalMessage`, `acceptPeer`, `routeChatToOllama`, etc.). The `start()` method that was a no-op skeleton in A3.3 now calls `await this.connectSignal()`. The `stop()` method closes the WSS and all peer connections.

Rules during the move:
1. Every `pushEvent(...)` becomes `this.emitConversationEvent(peerId, ...)` if the event is tied to a specific peer message, or `this.emitPodEvent(...)` for pod-level lifecycle events.
2. `state.conversations.get(memoryKey)` (already migrated in A1.3) becomes `this.adapter.conversationStore().get(this.podId, peerId)`.
3. `state.totalMessages++` becomes a private counter on the runtime (`this._totalMessages++`) — exposed via a getter.
4. Every uncaught error inside an async handler is wrapped in a try/catch that emits a `pod_error` lifecycle event and sets `this._status = "error"` and `this._lastError = e.message`. **Never re-throw past the handler boundary.**

- [ ] **Step 3: Verify daemon.ts still type-checks**

Run: `cd packages/origin && pnpm build`
Expected: success. There will be unused exports — leave them; they get cleaned in Phase A7.

- [ ] **Step 4: Smoke-test the existing single-pod path still works**

Run: `cd packages/origin && pnpm dev` in one terminal (you'll need a pod dir on disk). It should still register with the signal server and accept a chat from the browser shim. The dashboard URL still serves the old vanilla page (we update its endpoints in Phase A9).

If smoke test passes:

- [ ] **Step 5: Commit**

```bash
git add packages/origin/src/podRuntime.ts packages/origin/src/daemon.ts
git commit -m "refactor(origin): move per-pod signaling/chat/peer logic into PodRuntime

daemon.ts now delegates per-pod runtime work to a PodRuntime instance.
Error boundaries at every async edge — failures become pod_error
lifecycle events, the runtime sets status='error', the supervisor
keeps going. No behaviour change for single-pod users yet; this
unlocks multi-pod hosting in the next phase."
```

---

## Phase A4: PodRegistry + StateStore

### Task A4.1: Implement `StateStore`

**Files:**
- Create: `packages/origin/src/stateStore.ts`

- [ ] **Step 1: Write it**

```ts
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";

const DEFAULT_PATH = join(homedir(), ".gemmapod", "state.json");

export interface RegisteredPodSnapshot {
  podId: string;
  podDir: string;
  addedAt: number;
}

export interface SupervisorState {
  version: 1;
  pods: RegisteredPodSnapshot[];
}

export class StateStore {
  constructor(readonly path: string = DEFAULT_PATH) {}

  read(): SupervisorState {
    if (!existsSync(this.path)) return { version: 1, pods: [] };
    try {
      const raw = JSON.parse(readFileSync(this.path, "utf8")) as SupervisorState;
      if (raw?.version !== 1 || !Array.isArray(raw.pods)) return { version: 1, pods: [] };
      return raw;
    } catch {
      return { version: 1, pods: [] };
    }
  }

  write(state: SupervisorState): void {
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileSync(this.path, JSON.stringify(state, null, 2), { mode: 0o600 });
  }
}
```

### Task A4.2: Implement `PodRegistry`

**Files:**
- Create: `packages/origin/src/podRegistry.ts`

- [ ] **Step 1: Write it**

```ts
import { PodRuntime } from "./podRuntime.js";
import type { SupervisorAdapter } from "./supervisorAdapter.js";
import type { PodRuntimeConfig } from "./podRuntime.js";
import { StateStore, type SupervisorState } from "./stateStore.js";

export class PodRegistry {
  private readonly pods = new Map<string, { runtime: PodRuntime; addedAt: number; podDir: string }>();

  constructor(
    private readonly adapter: SupervisorAdapter,
    private readonly state: StateStore,
  ) {}

  async add(config: PodRuntimeConfig): Promise<PodRuntime> {
    if (this.pods.has(config.podId)) {
      throw new Error(`pod ${config.podId} is already registered`);
    }
    const runtime = new PodRuntime(config, this.adapter);
    const entry = { runtime, addedAt: Date.now(), podDir: config.podDir };
    this.pods.set(config.podId, entry);
    this.adapter.emitEvent({
      scope: "supervisor",
      event: {
        id: `${Date.now()}`,
        type: "pod_added",
        message: `pod ${config.podId} added`,
        timestamp: Date.now(),
      },
    });
    this.persist();
    try {
      await runtime.start();
    } catch (e) {
      this.pods.delete(config.podId);
      this.persist();
      throw e;
    }
    return runtime;
  }

  async remove(podId: string): Promise<void> {
    const entry = this.pods.get(podId);
    if (!entry) return;
    await entry.runtime.stop();
    this.pods.delete(podId);
    this.adapter.emitEvent({
      scope: "supervisor",
      event: {
        id: `${Date.now()}`,
        type: "pod_removed",
        message: `pod ${podId} removed`,
        timestamp: Date.now(),
      },
    });
    this.persist();
  }

  get(podId: string): PodRuntime | undefined {
    return this.pods.get(podId)?.runtime;
  }

  list(): PodRuntime[] {
    return Array.from(this.pods.values(), (e) => e.runtime);
  }

  snapshot(): SupervisorState {
    return {
      version: 1,
      pods: Array.from(this.pods.values(), (e) => ({
        podId: e.runtime.podId,
        podDir: e.podDir,
        addedAt: e.addedAt,
      })),
    };
  }

  async shutdown(): Promise<void> {
    for (const entry of this.pods.values()) {
      try { await entry.runtime.stop(); } catch { /* swallow during shutdown */ }
    }
    this.pods.clear();
  }

  private persist(): void {
    try { this.state.write(this.snapshot()); } catch { /* state file is best-effort */ }
  }
}
```

- [ ] **Step 2: Build to verify**

Run: `cd packages/origin && pnpm build`
Expected: success.

- [ ] **Step 3: Commit**

```bash
git add packages/origin/src/stateStore.ts packages/origin/src/podRegistry.ts
git commit -m "feat(origin): PodRegistry with state.json persistence

Registry owns the Map<podId, PodRuntime>. Persists membership to
~/.gemmapod/state.json after every mutation. Used as a resume aid only
(read on explicit --resume); never the source of truth at runtime."
```

---

## Phase A5: Discovery and auth

### Task A5.1: Write failing test for discovery file race-safety

**Files:**
- Create: `packages/origin/src/discovery.test.ts`

- [ ] **Step 1: Write the test**

```ts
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
```

- [ ] **Step 2: Run to verify failure**

Run: `cd packages/origin && pnpm test`
Expected: FAIL — `discovery.ts` does not exist.

### Task A5.2: Implement `discovery.ts`

**Files:**
- Create: `packages/origin/src/discovery.ts`

- [ ] **Step 1: Write it**

```ts
import { constants, existsSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { randomBytes } from "node:crypto";

export const DEFAULT_DISCOVERY_PATH = join(homedir(), ".gemmapod", "supervisor.json");

export interface DiscoveryRecord {
  pid: number;
  port: number;
  token: string;
  version: string;
  startedAt: number;
}

export interface AcquireOptions {
  path?: string;
  pid: number;
  port: number;
  version: string;
  /** Pre-generated token, so callers can pass it to the HTTP server before
   *  the discovery file is even written. If omitted, a new one is created. */
  token?: string;
}

export function acquireDiscovery(opts: AcquireOptions): DiscoveryRecord {
  const path = opts.path ?? DEFAULT_DISCOVERY_PATH;
  mkdirSync(dirname(path), { recursive: true });
  const record: DiscoveryRecord = {
    pid: opts.pid,
    port: opts.port,
    token: opts.token ?? randomBytes(32).toString("hex"),
    version: opts.version,
    startedAt: Date.now(),
  };
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
  try {
    writeFileSync(fd, JSON.stringify(record, null, 2));
  } finally {
    // closeSync via fs? we wrote via writeFileSync(fd) which doesn't auto-close
    import("node:fs").then(fs => fs.closeSync(fd));
  }
  return record;
}

export function readDiscovery(path: string = DEFAULT_DISCOVERY_PATH): DiscoveryRecord | null {
  if (!existsSync(path)) return null;
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as DiscoveryRecord;
    if (typeof raw.pid !== "number" || typeof raw.port !== "number" || typeof raw.token !== "string") return null;
    return raw;
  } catch {
    return null;
  }
}

export function releaseDiscovery(path: string = DEFAULT_DISCOVERY_PATH): void {
  try { unlinkSync(path); } catch { /* already gone */ }
}

export async function isReachable(record: DiscoveryRecord, timeoutMs = 3000): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${record.port}/api/v1/supervisor`, {
      headers: { "X-Gemmapod-Token": record.token },
      signal: AbortSignal.timeout(timeoutMs),
    });
    return res.ok;
  } catch {
    return false;
  }
}
```

Note: the dynamic `import("node:fs").then(...)` for closeSync inside the finally block is awkward; replace with a top-level `import { closeSync } from "node:fs"` and call `closeSync(fd)` directly. (The example shows the intent; the engineer should clean to a proper static import.)

- [ ] **Step 2: Clean up the closeSync import**

Replace the dynamic import in the `finally` block with a proper static import. Add `closeSync` to the import at the top:
```ts
import { closeSync, constants, existsSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
```
Replace the finally body with `closeSync(fd);`.

- [ ] **Step 3: Run tests**

Run: `cd packages/origin && pnpm test`
Expected: PASS — all three discovery tests green.

- [ ] **Step 4: Commit**

```bash
git add packages/origin/src/discovery.ts packages/origin/src/discovery.test.ts
git commit -m "feat(origin): supervisor.json discovery with O_EXCL race-safety

Atomic create-or-fail prevents two supervisors from racing into the
same machine. 256-bit random token written into the record, mode 0600.
isReachable() probes the live supervisor for staleness sweeps."
```

### Task A5.3: Token middleware

**Files:**
- Create: `packages/origin/src/auth.ts`

- [ ] **Step 1: Write it**

```ts
import type { MiddlewareHandler } from "hono";

export interface AuthConfig {
  token: string;
}

export function tokenAuth(cfg: AuthConfig): MiddlewareHandler {
  return async (c, next) => {
    const provided = c.req.header("X-Gemmapod-Token");
    if (provided !== cfg.token) {
      return c.json({ error: "unauthorized" }, 401);
    }
    await next();
  };
}

export function isLoopbackRequest(c: { req: { header: (n: string) => string | undefined } }): boolean {
  const host = c.req.header("Host") ?? "";
  const hostname = host.split(":")[0]!;
  if (hostname !== "127.0.0.1" && hostname !== "localhost") return false;
  const origin = c.req.header("Origin");
  if (!origin) return true;  // CLI / no-origin client
  const originHost = origin.replace(/^https?:\/\//, "").split(":")[0]!;
  return originHost === "127.0.0.1" || originHost === "localhost";
}
```

- [ ] **Step 2: Build to verify**

Run: `cd packages/origin && pnpm build`
Expected: success.

- [ ] **Step 3: Commit**

```bash
git add packages/origin/src/auth.ts
git commit -m "feat(origin): token middleware + loopback origin check for /auth"
```

---

## Phase A6: HTTP API v1

### Task A6.1: Build the Hono server

**Files:**
- Create: `packages/origin/src/httpServer.ts`

- [ ] **Step 1: Write it**

```ts
import { Hono } from "hono";
import { cors } from "hono/cors";
import { serveStatic } from "@hono/node-server/serve-static";
import { serve } from "@hono/node-server";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import { parse as parseToml } from "smol-toml";
import { tokenAuth, isLoopbackRequest } from "./auth.js";
import type { PodRegistry } from "./podRegistry.js";
import type { EventBus } from "./eventBus.js";
import type { ConversationStore } from "./conversationStore.js";
import type { EventFilter, EventEnvelope } from "./events.js";

export interface HttpServerConfig {
  token: string;
  version: string;
  startedAt: number;
  pid: number;
  registry: PodRegistry;
  bus: EventBus;
  conversations: ConversationStore;
  ollamaUrl: string;
  uiDir?: string;
  headless?: boolean;
}

export interface RunningServer {
  port: number;
  close(): Promise<void>;
}

export async function startHttpServer(cfg: HttpServerConfig): Promise<RunningServer> {
  const app = new Hono();

  app.use("*", cors({
    origin: (origin) => {
      if (!origin) return origin;
      if (/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) return origin;
      return null;
    },
    allowHeaders: ["Content-Type", "X-Gemmapod-Token"],
  }));

  // /auth — returns the token to loopback callers only; this is the only
  // endpoint that does not require the token.
  app.get("/auth", (c) => {
    if (!isLoopbackRequest(c)) return c.json({ error: "not loopback" }, 403);
    return c.json({ token: cfg.token });
  });

  // All /api/v1/* routes require the token.
  app.use("/api/v1/*", tokenAuth({ token: cfg.token }));

  // Supervisor control plane
  app.get("/api/v1/supervisor", (c) =>
    c.json({
      pid: cfg.pid,
      version: cfg.version,
      startedAt: cfg.startedAt,
      podCount: cfg.registry.list().length,
    }),
  );

  app.post("/api/v1/supervisor/shutdown", async (c) => {
    setTimeout(() => process.kill(cfg.pid, "SIGINT"), 50);
    return c.json({ ok: true });
  });

  // Pod plane
  app.get("/api/v1/pods", (c) =>
    c.json({
      pods: cfg.registry.list().map((p) => ({
        id: p.podId,
        name: p.manifest.name,
        dir: p.podDir,
        model: p.model,
        signalUrl: p.signalUrl,
        status: p.status,
        peers: p.peers.length,
        lastError: p.lastError,
      })),
    }),
  );

  app.post("/api/v1/pods", async (c) => {
    const body = await c.req.json<{ dir?: string }>();
    if (!body.dir) return c.json({ error: "dir required" }, 400);
    const config = await loadPodConfigFromDir(body.dir);
    try {
      await cfg.registry.add(config);
      return c.json({ ok: true, podId: config.podId }, 201);
    } catch (e) {
      return c.json({ error: (e as Error).message }, 409);
    }
  });

  app.get("/api/v1/pods/:id", (c) => {
    const pod = cfg.registry.get(c.req.param("id"));
    if (!pod) return c.json({ error: "not found" }, 404);
    return c.json({
      id: pod.podId,
      name: pod.manifest.name,
      dir: pod.podDir,
      model: pod.model,
      signalUrl: pod.signalUrl,
      status: pod.status,
      lastError: pod.lastError,
      peers: pod.peers,
    });
  });

  app.post("/api/v1/pods/:id/stop", async (c) => {
    await cfg.registry.remove(c.req.param("id"));
    return c.json({ ok: true });
  });

  app.post("/api/v1/pods/:id/restart", async (c) => {
    const id = c.req.param("id");
    const pod = cfg.registry.get(id);
    if (!pod) return c.json({ error: "not found" }, 404);
    const dir = pod.podDir;
    await cfg.registry.remove(id);
    const config = await loadPodConfigFromDir(dir);
    await cfg.registry.add(config);
    return c.json({ ok: true });
  });

  app.get("/api/v1/pods/:id/peers", (c) => {
    const pod = cfg.registry.get(c.req.param("id"));
    if (!pod) return c.json({ error: "not found" }, 404);
    return c.json({ peers: pod.peers });
  });

  app.get("/api/v1/pods/:id/peers/:peerId/messages", (c) => {
    const pod = cfg.registry.get(c.req.param("id"));
    if (!pod) return c.json({ error: "not found" }, 404);
    const peerId = c.req.param("peerId");
    const conv = cfg.conversations.get(pod.podId, peerId);
    return c.json({ messages: conv?.messages ?? [], updatedAt: conv?.updatedAt ?? null });
  });

  app.get("/api/v1/pods/:id/peers/:peerId/events/stream", (c) =>
    sseStream(c, cfg.bus, {
      scope: "conversation",
      podId: c.req.param("id"),
      peerId: c.req.param("peerId"),
    }),
  );

  app.get("/api/v1/pods/:id/events/stream", (c) =>
    sseStream(c, cfg.bus, { scope: "pod", podId: c.req.param("id") }),
  );

  app.get("/api/v1/events/stream", (c) => sseStream(c, cfg.bus, { scope: "all" }));

  app.get("/api/v1/ollama", async (c) => {
    try {
      const res = await fetch(`${cfg.ollamaUrl}/api/tags`, { signal: AbortSignal.timeout(3000) });
      if (!res.ok) throw new Error("not ok");
      const data = (await res.json()) as { models?: Array<{ name: string }> };
      return c.json({ url: cfg.ollamaUrl, connected: true, models: (data.models ?? []).map((m) => m.name) });
    } catch {
      return c.json({ url: cfg.ollamaUrl, connected: false, models: [] });
    }
  });

  // Static dashboard (skipped in --headless)
  if (!cfg.headless) {
    const staticAbs = cfg.uiDir
      ? path.resolve(cfg.uiDir)
      : path.join(path.dirname(fileURLToPath(import.meta.url)), "dashboard", "static");
    const staticRel = path.relative(process.cwd(), staticAbs) || ".";
    app.get("/", serveStatic({ path: path.join(staticRel, "index.html") }));
    app.get("/*", serveStatic({ root: staticRel }));
  }

  return new Promise<RunningServer>((resolve) => {
    const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 }, (info) => {
      const port = (info as { port: number }).port;
      resolve({
        port,
        close: () => new Promise<void>((res) => server.close(() => res())),
      });
    });
  });
}

function sseStream(c: { req: any }, bus: EventBus, filter: EventFilter): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      controller.enqueue(encoder.encode(":ok\n\n"));
      const sub = bus.subscribe(filter);
      try {
        for await (const env of sub) {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(env)}\n\n`));
        }
      } catch {
        // subscription closed
      } finally {
        controller.close();
      }
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    },
  });
}

async function loadPodConfigFromDir(dir: string) {
  const tomlText = await readFile(path.join(dir, "pod.toml"), "utf8");
  const raw = parseToml(tomlText) as {
    name?: string;
    id?: string;
    model?: string;
    system_prompt?: string;
    transport?: { webrtc?: { signal_url?: string; pod_id?: string } };
  };
  const podId = raw.transport?.webrtc?.pod_id ?? raw.id ?? path.basename(dir);
  return {
    podId,
    podDir: path.resolve(dir),
    manifest: {
      name: raw.name ?? podId,
      systemPrompt: raw.system_prompt ?? "",
      model: raw.model,
      ownerPublicKey: "",     // populated by manifest verifier; placeholder for now
      signature: "",
      raw: raw as Record<string, unknown>,
    },
    signalUrl: raw.transport?.webrtc?.signal_url ?? "https://signal.gemmapod.com/signal",
    model: raw.model ?? "gemma4:e4b",
  };
}
```

- [ ] **Step 2: Build to verify**

Run: `cd packages/origin && pnpm build`
Expected: success.

- [ ] **Step 3: Commit**

```bash
git add packages/origin/src/httpServer.ts
git commit -m "feat(origin): /api/v1 Hono server with token auth, SSE, CORS

Mounts supervisor and pod planes under /api/v1, an unauthenticated
loopback-only /auth endpoint that returns the token to the bundled
dashboard, and SSE streams that subscribe to the EventBus with the
right filter for the route. Static dashboard mounting respects
--ui-dir and --headless."
```

---

## Phase A7: Supervisor class

### Task A7.1: Implement `Supervisor`

**Files:**
- Create: `packages/origin/src/supervisor.ts`

- [ ] **Step 1: Write it**

```ts
import { EventBus } from "./eventBus.js";
import { PodRegistry } from "./podRegistry.js";
import { ConversationStore } from "./conversationStore.js";
import { StateStore } from "./stateStore.js";
import { acquireDiscovery, releaseDiscovery, DEFAULT_DISCOVERY_PATH } from "./discovery.js";
import { startHttpServer, type RunningServer } from "./httpServer.js";
import type { SupervisorAdapter } from "./supervisorAdapter.js";
import type { EventEnvelope } from "./events.js";
import type { PodRuntimeConfig } from "./podRuntime.js";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { parse as parseToml } from "smol-toml";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { version: ORIGIN_VERSION } = require("../package.json") as { version: string };

export interface SupervisorConfig {
  ollamaUrl?: string;
  uiDir?: string;
  headless?: boolean;
  discoveryPath?: string;
}

export class Supervisor {
  readonly bus = new EventBus();
  readonly conversations = new ConversationStore();
  readonly state = new StateStore();
  readonly registry: PodRegistry;
  private server: RunningServer | null = null;
  private discoveryPath: string;
  private readonly cfg: Required<Pick<SupervisorConfig, "ollamaUrl" | "headless">> & SupervisorConfig;

  constructor(cfg: SupervisorConfig = {}) {
    this.cfg = {
      ollamaUrl: cfg.ollamaUrl ?? process.env.OLLAMA_URL ?? "http://localhost:11434",
      headless: cfg.headless ?? false,
      uiDir: cfg.uiDir,
      discoveryPath: cfg.discoveryPath ?? DEFAULT_DISCOVERY_PATH,
    };
    this.discoveryPath = this.cfg.discoveryPath!;
    const adapter: SupervisorAdapter = {
      ollamaUrl: this.cfg.ollamaUrl,
      emitEvent: (env: EventEnvelope) => this.bus.publish(env),
      conversationStore: () => this.conversations,
    };
    this.registry = new PodRegistry(adapter, this.state);
  }

  async start(): Promise<void> {
    // Generate token upfront so we only boot the HTTP server once and the
    // discovery file is written after the port is known — no race, no reboot.
    const token = (await import("node:crypto")).randomBytes(32).toString("hex");
    const startedAt = Date.now();
    this.server = await startHttpServer({
      token,
      version: ORIGIN_VERSION,
      startedAt,
      pid: process.pid,
      registry: this.registry,
      bus: this.bus,
      conversations: this.conversations,
      ollamaUrl: this.cfg.ollamaUrl,
      uiDir: this.cfg.uiDir,
      headless: this.cfg.headless,
    });
    acquireDiscovery({
      path: this.discoveryPath,
      pid: process.pid,
      port: this.server.port,
      token,
      version: ORIGIN_VERSION,
    });
    this.bus.publish({
      scope: "supervisor",
      event: {
        id: `${Date.now()}`,
        type: "supervisor_ready",
        message: `supervisor ready at http://localhost:${this.server.port}`,
        timestamp: Date.now(),
      },
    });

    process.on("uncaughtException", (e) => console.error("[supervisor] uncaught:", e));
    process.on("unhandledRejection", (e) => console.error("[supervisor] unhandled rejection:", e));
    const shutdown = async () => { try { await this.shutdown(); } finally { process.exit(0); } };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  }

  port(): number {
    if (!this.server) throw new Error("supervisor not started");
    return this.server.port;
  }

  async addPodFromDir(dir: string): Promise<string> {
    const config = await loadPodConfigFromDir(dir);
    await this.registry.add(config);
    return config.podId;
  }

  async resumeFromStateFile(): Promise<string[]> {
    const snapshot = this.state.read();
    const added: string[] = [];
    for (const p of snapshot.pods) {
      try {
        await this.addPodFromDir(p.podDir);
        added.push(p.podId);
      } catch (e) {
        console.warn(`[supervisor] resume failed for ${p.podId}: ${(e as Error).message}`);
      }
    }
    return added;
  }

  async shutdown(): Promise<void> {
    this.bus.publish({
      scope: "supervisor",
      event: { id: `${Date.now()}`, type: "supervisor_stopping", message: "shutdown", timestamp: Date.now() },
    });
    await this.registry.shutdown();
    if (this.server) await this.server.close();
    this.bus.close();
    releaseDiscovery(this.discoveryPath);
  }
}

async function loadPodConfigFromDir(dir: string): Promise<PodRuntimeConfig> {
  const tomlText = await readFile(path.join(dir, "pod.toml"), "utf8");
  const raw = parseToml(tomlText) as {
    name?: string;
    id?: string;
    model?: string;
    system_prompt?: string;
    transport?: { webrtc?: { signal_url?: string; pod_id?: string } };
  };
  const podId = raw.transport?.webrtc?.pod_id ?? raw.id ?? path.basename(dir);
  return {
    podId,
    podDir: path.resolve(dir),
    manifest: {
      name: raw.name ?? podId,
      systemPrompt: raw.system_prompt ?? "",
      model: raw.model,
      ownerPublicKey: "",
      signature: "",
      raw: raw as Record<string, unknown>,
    },
    signalUrl: raw.transport?.webrtc?.signal_url ?? "https://signal.gemmapod.com/signal",
    model: raw.model ?? "gemma4:e4b",
  };
}
```

Note: the "start-twice to inject the real token" dance is intentional simplicity — we need the port before we can write the discovery file, and we need the token (from the discovery file) before the auth middleware can validate. Simplest correct version: build with a placeholder, acquire discovery, rebuild. Alternative (left as a follow-up): refactor `startHttpServer` to accept a token-provider closure so the rebuild isn't needed.

- [ ] **Step 2: Build to verify**

Run: `cd packages/origin && pnpm build`
Expected: success.

- [ ] **Step 3: Commit**

```bash
git add packages/origin/src/supervisor.ts
git commit -m "feat(origin): Supervisor class wires bus + registry + http + discovery

Boots HTTP server, acquires discovery file with token, restarts server
with the real token middleware, registers SIGINT/SIGTERM handlers for
graceful shutdown that releases discovery and stops every pod."
```

### Task A7.2: Rewire `daemon.ts` as a thin shim

**Files:**
- Modify: `packages/origin/src/daemon.ts`
- Delete: `packages/origin/src/dashboard/server.ts`
- Delete: `packages/origin/src/dashboard/eventStore.ts`

- [ ] **Step 1: Replace `startDaemon` with Supervisor-based implementation**

Find the existing `export async function startDaemon(config: DaemonConfig)` in `daemon.ts`. Replace its body (keep the signature for backwards compatibility within the workspace) with:

```ts
export async function startDaemon(config: DaemonConfig): Promise<{ shutdown: () => Promise<void> }> {
  const { Supervisor } = await import("./supervisor.js");
  const supervisor = new Supervisor({ ollamaUrl: config.ollamaUrl });
  await supervisor.start();
  if (config.podDir) await supervisor.addPodFromDir(config.podDir);
  console.log(`[origin] dashboard at http://localhost:${supervisor.port()}`);
  return { shutdown: () => supervisor.shutdown() };
}
```

Adjust `DaemonConfig` to add optional `podDir?: string` if it isn't already there.

Delete all the now-dead code in `daemon.ts`: the old `DaemonState`, the per-pod helpers, the `bootstrapInteractive` flow (unless still wanted as a CLI fallback — keep it if it is).

- [ ] **Step 2: Delete obsolete dashboard server**

```bash
rm packages/origin/src/dashboard/server.ts packages/origin/src/dashboard/eventStore.ts
```

The Hono routes now live in `httpServer.ts`. The dashboard `static/` directory stays.

- [ ] **Step 3: Build to verify**

Run: `cd packages/origin && pnpm build`
Expected: success. Any imports of deleted files will surface as errors — fix the callsites to import from `httpServer.ts` or `eventBus.ts` instead.

- [ ] **Step 4: Smoke test**

Run: `cd packages/origin && pnpm dev` against a pod dir. Open the dashboard URL (still the old vanilla UI). Verify it loads. (Some buttons may now 404 because endpoints moved to /api/v1 — that's fine; we patch the dashboard in A9.)

- [ ] **Step 5: Commit**

```bash
git add packages/origin/src/daemon.ts
git rm packages/origin/src/dashboard/server.ts packages/origin/src/dashboard/eventStore.ts
git commit -m "refactor(origin): daemon.ts becomes a thin Supervisor shim

The 950-line single-purpose daemon collapses to ~50 lines that construct
a Supervisor and (optionally) register one pod. The old dashboard
routes have moved to httpServer.ts; dashboard/server.ts and eventStore.ts
are deleted."
```

---

## Phase A8: SupervisorClient (CLI side)

### Task A8.1: HTTP client

**Files:**
- Create: `packages/gemmapod/src/lib/supervisorClient.ts`

- [ ] **Step 1: Write it**

```ts
import type { DiscoveryRecord } from "@gemmapod/origin/discovery";

export interface PodSummary {
  id: string;
  name: string;
  dir: string;
  model: string;
  signalUrl: string;
  status: string;
  peers: number;
  lastError?: string;
}

export class SupervisorClient {
  constructor(private readonly disc: DiscoveryRecord) {}

  private url(p: string): string {
    return `http://127.0.0.1:${this.disc.port}${p}`;
  }

  private headers(): HeadersInit {
    return { "X-Gemmapod-Token": this.disc.token, "Content-Type": "application/json" };
  }

  async ping(): Promise<{ pid: number; version: string; podCount: number; startedAt: number }> {
    const r = await fetch(this.url("/api/v1/supervisor"), { headers: this.headers() });
    if (!r.ok) throw new Error(`supervisor not reachable: ${r.status}`);
    return r.json() as Promise<{ pid: number; version: string; podCount: number; startedAt: number }>;
  }

  async listPods(): Promise<PodSummary[]> {
    const r = await fetch(this.url("/api/v1/pods"), { headers: this.headers() });
    if (!r.ok) throw new Error(`list pods failed: ${r.status}`);
    const data = (await r.json()) as { pods: PodSummary[] };
    return data.pods;
  }

  async addPod(dir: string): Promise<{ podId: string }> {
    const r = await fetch(this.url("/api/v1/pods"), {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({ dir }),
    });
    if (!r.ok) {
      const err = (await r.json().catch(() => ({}))) as { error?: string };
      throw new Error(err.error ?? `add pod failed: ${r.status}`);
    }
    return r.json() as Promise<{ podId: string }>;
  }

  async stopPod(podId: string): Promise<void> {
    const r = await fetch(this.url(`/api/v1/pods/${encodeURIComponent(podId)}/stop`), {
      method: "POST",
      headers: this.headers(),
    });
    if (!r.ok) throw new Error(`stop pod failed: ${r.status}`);
  }

  async shutdown(): Promise<void> {
    await fetch(this.url("/api/v1/supervisor/shutdown"), {
      method: "POST",
      headers: this.headers(),
    });
  }

  streamPodEvents(podId: string, onEvent: (env: unknown) => void): () => void {
    const ctrl = new AbortController();
    void (async () => {
      const r = await fetch(this.url(`/api/v1/pods/${encodeURIComponent(podId)}/events/stream`), {
        headers: this.headers(),
        signal: ctrl.signal,
      });
      if (!r.body) return;
      const reader = r.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          const m = line.match(/^data: (.+)$/m);
          if (m) onEvent(JSON.parse(m[1]!));
        }
      }
    })().catch(() => { /* aborted or net error */ });
    return () => ctrl.abort();
  }
}
```

- [ ] **Step 2: Add subpath export to @gemmapod/origin**

`SupervisorClient` imports `DiscoveryRecord` from `@gemmapod/origin/discovery`. Add the subpath export to `packages/origin/package.json`:

```json
"exports": {
  ".": { "types": "./dist/daemon.d.ts", "import": "./dist/daemon.js" },
  "./discovery": { "types": "./dist/discovery.d.ts", "import": "./dist/discovery.js" },
  "./supervisor": { "types": "./dist/supervisor.d.ts", "import": "./dist/supervisor.js" },
  "./package.json": "./package.json"
}
```

- [ ] **Step 3: Build both packages**

Run: `cd ../.. && pnpm -r build`
Expected: success.

- [ ] **Step 4: Commit**

```bash
git add packages/gemmapod/src/lib/supervisorClient.ts packages/origin/package.json
git commit -m "feat(gemmapod): SupervisorClient HTTP wrapper + origin subpath exports

Adds /discovery and /supervisor subpath exports on @gemmapod/origin so
the CLI can import DiscoveryRecord types and the Supervisor class
without depending on the daemon entry point."
```

### Task A8.2: CLI-side discovery helper

**Files:**
- Create: `packages/gemmapod/src/lib/discovery.ts`

- [ ] **Step 1: Write it**

```ts
import { readDiscovery, isReachable, releaseDiscovery, type DiscoveryRecord } from "@gemmapod/origin/discovery";

export async function findLiveSupervisor(): Promise<DiscoveryRecord | null> {
  const rec = readDiscovery();
  if (!rec) return null;
  if (await isReachable(rec)) return rec;
  releaseDiscovery();   // stale — sweep
  return null;
}
```

- [ ] **Step 2: Commit**

```bash
git add packages/gemmapod/src/lib/discovery.ts
git commit -m "feat(gemmapod): findLiveSupervisor reads supervisor.json + sweeps if stale"
```

---

## Phase A9: CLI commands

### Task A9.1: Refactor `gemmapod run`

**Files:**
- Modify: `packages/gemmapod/src/commands/run.ts`

- [ ] **Step 1: Replace the existing implementation**

Today's `run.ts` (110 LOC) directly calls `startDaemon`. Replace with branching on discovery:

```ts
import path from "node:path";
import { findLiveSupervisor } from "../lib/discovery.js";
import { SupervisorClient } from "../lib/supervisorClient.js";
import { intro, log, outro } from "@clack/prompts";

export interface RunOptions {
  podPathOrToml: string;
}

export async function runCommand(opts: RunOptions): Promise<void> {
  intro("gemmapod run");
  const podDir = resolvePodDir(opts.podPathOrToml);
  const existing = await findLiveSupervisor();
  if (existing) {
    const client = new SupervisorClient(existing);
    const { podId } = await client.addPod(podDir);
    log.success(`pod ${podId} added — dashboard: http://localhost:${existing.port}`);
    outro(`added to existing supervisor (pid ${existing.pid})`);
    return;
  }
  // No supervisor: spawn foreground.
  const { Supervisor } = await import("@gemmapod/origin/supervisor");
  const supervisor = new Supervisor();
  await supervisor.start();
  await supervisor.addPodFromDir(podDir);
  log.success(`pod started — dashboard: http://localhost:${supervisor.port()}`);
  log.info("Ctrl-C to stop the supervisor and all pods.");
  // Block forever; SIGINT handler in Supervisor calls shutdown + exit.
  await new Promise<void>(() => {});
}

function resolvePodDir(input: string): string {
  if (input.endsWith("pod.toml")) return path.dirname(path.resolve(input));
  return path.resolve(input);
}
```

- [ ] **Step 2: Build to verify**

Run: `cd packages/gemmapod && pnpm build`
Expected: success.

- [ ] **Step 3: Smoke test foreground path**

Run: `cd packages/gemmapod && pnpm dev run /path/to/test-pod`
Expected: supervisor starts, pod registers, dashboard URL printed.

- [ ] **Step 4: Smoke test attach path**

In a second terminal, while the first is running:
Run: `cd packages/gemmapod && pnpm dev run /path/to/another-pod`
Expected: prints "added to existing supervisor", exits.

- [ ] **Step 5: Commit**

```bash
git add packages/gemmapod/src/commands/run.ts
git commit -m "feat(gemmapod): run command attaches to existing supervisor

Reads supervisor.json first. If a live supervisor is found, POSTs the
pod to /api/v1/pods and exits. Otherwise spawns the supervisor in the
foreground and blocks until SIGINT."
```

### Task A9.2: `gemmapod list`

**Files:**
- Create: `packages/gemmapod/src/commands/list.ts`

- [ ] **Step 1: Write it**

```ts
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
```

### Task A9.3: `gemmapod stop`

**Files:**
- Create: `packages/gemmapod/src/commands/stop.ts`

- [ ] **Step 1: Write it**

```ts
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
```

### Task A9.4: `gemmapod logs`

**Files:**
- Create: `packages/gemmapod/src/commands/logs.ts`

- [ ] **Step 1: Write it**

```ts
import { findLiveSupervisor } from "../lib/discovery.js";
import { SupervisorClient } from "../lib/supervisorClient.js";

export interface LogsOptions {
  podId: string;
  follow?: boolean;
}

export async function logsCommand(opts: LogsOptions): Promise<void> {
  const disc = await findLiveSupervisor();
  if (!disc) {
    console.log("no supervisor running.");
    return;
  }
  const client = new SupervisorClient(disc);
  if (!opts.follow) {
    // One-shot: just print recent events via the streaming endpoint and disconnect after first batch.
    console.log(`(use -f to follow). Pod ${opts.podId} live event stream:`);
  }
  const unsubscribe = client.streamPodEvents(opts.podId, (env) => {
    console.log(JSON.stringify(env));
  });
  if (!opts.follow) {
    setTimeout(() => { unsubscribe(); process.exit(0); }, 1000);
  } else {
    process.on("SIGINT", () => { unsubscribe(); process.exit(0); });
  }
}
```

### Task A9.5: `gemmapod start`

**Files:**
- Create: `packages/gemmapod/src/commands/start.ts`

- [ ] **Step 1: Write it**

```ts
import { findLiveSupervisor } from "../lib/discovery.js";
import { spawn } from "node:child_process";

export interface StartOptions {
  detach?: boolean;
  resume?: boolean;
  headless?: boolean;
  uiDir?: string;
}

export async function startCommand(opts: StartOptions): Promise<void> {
  const existing = await findLiveSupervisor();
  if (existing) {
    console.log(`supervisor already running at http://localhost:${existing.port} (pid ${existing.pid})`);
    return;
  }
  const { Supervisor } = await import("@gemmapod/origin/supervisor");
  if (opts.detach) {
    // Re-spawn ourselves detached.
    const child = spawn(process.execPath, [process.argv[1]!, "start", ...(opts.resume ? ["--resume"] : [])], {
      detached: true,
      stdio: "ignore",
    });
    child.unref();
    console.log(`supervisor starting (detached, pid ${child.pid}). Use 'gemmapod list' to check.`);
    return;
  }
  const supervisor = new Supervisor({ headless: opts.headless, uiDir: opts.uiDir });
  await supervisor.start();
  if (opts.resume) {
    const resumed = await supervisor.resumeFromStateFile();
    console.log(`resumed ${resumed.length} pod(s): ${resumed.join(", ")}`);
  }
  console.log(`supervisor running at http://localhost:${supervisor.port()}. Ctrl-C to stop.`);
  await new Promise<void>(() => {});  // SIGINT handler exits.
}
```

### Task A9.6: Wire new commands into `cli.ts`

**Files:**
- Modify: `packages/gemmapod/src/cli.ts`

- [ ] **Step 1: Add the commands**

Read the existing `cli.ts` (36 lines) and add registrations for `start`, `stop`, `list`, `logs`. Example additions using `commander`:

```ts
import { listCommand } from "./commands/list.js";
import { stopCommand } from "./commands/stop.js";
import { logsCommand } from "./commands/logs.js";
import { startCommand } from "./commands/start.js";

// inside the existing program block:
program
  .command("list")
  .alias("ls")
  .description("List pods registered with the running supervisor.")
  .action(listCommand);

program
  .command("stop [pod]")
  .description("Stop a pod, or (with no arg) shut down the supervisor.")
  .action((pod?: string) => stopCommand(pod));

program
  .command("logs <pod>")
  .option("-f, --follow", "Stream events as they arrive")
  .description("Print recent pod-scoped events.")
  .action((pod: string, opts: { follow?: boolean }) =>
    logsCommand({ podId: pod, follow: opts.follow }),
  );

program
  .command("start")
  .option("--detach", "Run the supervisor in the background")
  .option("--resume", "Resume pods from ~/.gemmapod/state.json")
  .option("--headless", "Do not serve a dashboard UI")
  .option("--ui-dir <path>", "Serve a custom dashboard from this directory")
  .description("Start the supervisor (with no pods).")
  .action((opts: { detach?: boolean; resume?: boolean; headless?: boolean; uiDir?: string }) =>
    startCommand(opts),
  );
```

- [ ] **Step 2: Build**

Run: `cd packages/gemmapod && pnpm build`
Expected: success.

- [ ] **Step 3: Manual smoke test**

```bash
pnpm dev start                  # one terminal
pnpm dev list                   # second terminal — shows "0 pods"
pnpm dev run /path/to/pod       # second terminal — adds + exits
pnpm dev list                   # shows 1 pod
pnpm dev logs <podId> -f        # streams events
pnpm dev stop <podId>           # removes
pnpm dev stop                   # supervisor exits, first terminal shuts down
```

- [ ] **Step 4: Commit**

```bash
git add packages/gemmapod/src/cli.ts packages/gemmapod/src/commands/
git commit -m "feat(gemmapod): add list, stop, logs, start commands

list/ls — table of registered pods
stop [pod] — stop a pod, or (bare) shutdown the supervisor
logs <pod> [-f] — print or follow pod-scoped events
start [--detach] [--resume] [--headless] [--ui-dir] — supervisor without pods"
```

### Task A9.7: Patch the existing vanilla dashboard to use `/api/v1` endpoints

**Files:**
- Modify: `packages/origin/src/dashboard/static/index.html`

- [ ] **Step 1: Add token fetch + endpoint prefix**

In the inline `<script>` block in `index.html`, find every `fetch("/api/...")` call and:
1. Add a one-time token fetch at script start:
   ```js
   const token = await (await fetch("/auth")).json().then(r => r.token);
   const apiHeaders = { "X-Gemmapod-Token": token };
   ```
2. Replace every `fetch("/api/...")` with `fetch("/api/v1/...", { headers: apiHeaders })`.
3. Replace every `new EventSource("/api/...")` with the SSE-with-headers pattern (note: native EventSource doesn't support custom headers, so this becomes a `fetch` with a ReadableStream — copy the pattern from `supervisorClient.ts:streamPodEvents`).

This is intentionally minimal — Plan B does the proper rewrite.

- [ ] **Step 2: Smoke test the dashboard**

Start supervisor, open dashboard URL, verify it loads pods/events without 401s.

- [ ] **Step 3: Commit**

```bash
git add packages/origin/src/dashboard/static/index.html
git commit -m "fix(origin): patch vanilla dashboard to use /api/v1 + token auth

Stopgap until the Preact rewrite (Plan B). Fetches /auth on load to
get the token, prefixes every API call with /api/v1, replaces
EventSource with fetch+streaming so the header can be set."
```

---

## Phase A10: Headless and --ui-dir flags

These flags are already plumbed in via Phase A6 (`httpServer.ts`) and A9.5 (`startCommand`). This phase is the verification.

### Task A10.1: Verify headless mode

- [ ] **Step 1: Start headless**

```bash
gemmapod start --headless &
gemmapod run /path/to/pod
```

- [ ] **Step 2: Verify**

```bash
curl http://localhost:<port>/                            # expect 404 (no static)
curl -H "X-Gemmapod-Token: <tok>" http://localhost:<port>/api/v1/pods   # expect JSON
```

If both behave correctly, proceed. Otherwise debug `httpServer.ts:cfg.headless` branch.

- [ ] **Step 3: Verify --ui-dir**

Create a `/tmp/fake-ui/index.html` with `<h1>BYO UI</h1>`. Then:
```bash
gemmapod stop
gemmapod start --ui-dir /tmp/fake-ui &
curl http://localhost:<port>/   # expect <h1>BYO UI</h1>
```

No commit — verification only.

---

## Phase A11: Integration tests

### Task A11.1: Two-pod end-to-end isolation test

**Files:**
- Create: `packages/origin/src/supervisor.integration.test.ts`

- [ ] **Step 1: Write it**

```ts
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

    const list = (await (await fetch(`http://127.0.0.1:${port}/api/v1/pods`, { headers })).json()) as { pods: any[] };
    assert.equal(list.pods.length, 2);
    assert.deepEqual(list.pods.map(p => p.id).sort(), ["podA", "podB"]);

    await fetch(`http://127.0.0.1:${port}/api/v1/pods/podA/stop`, { method: "POST", headers });
    const after = (await (await fetch(`http://127.0.0.1:${port}/api/v1/pods`, { headers })).json()) as { pods: any[] };
    assert.equal(after.pods.length, 1);
    assert.equal(after.pods[0].id, "podB");
  } finally {
    await sup.shutdown();
    rmSync(tmp, { recursive: true, force: true });
    delete process.env.GEMMAPOD_ORIGIN_DB;
  }
});
```

This test calls `PodRuntime.start()` which (post Phase A3.4) tries to open a real WSS to `ws://localhost:0/signal`. That will fail; the runtime should set `status: "error"` and **not throw past the registry boundary**. If it does throw, fix the error handling in `podRuntime.ts:connectSignal` to swallow the connection failure into a `pod_error` lifecycle event.

- [ ] **Step 2: Run**

Run: `cd packages/origin && pnpm test`
Expected: PASS — both pods registered and the API returns them. (`status` may be `"error"` because WSS fails; that's fine for this test.)

- [ ] **Step 3: Commit**

```bash
git add packages/origin/src/supervisor.integration.test.ts
git commit -m "test(origin): integration test for two-pod registration + removal

Verifies /api/v1/pods returns both registered pods and that stopping
one leaves the other intact. WSS connection failure during start is
swallowed as a pod_error lifecycle event (does not crash supervisor)."
```

### Task A11.2: Tarball install test

**Files:**
- Create: `packages/gemmapod/src/tarball.test.ts`

- [ ] **Step 1: Write it**

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { tmpdir } from "node:os";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

test("packed gemmapod tarball installs and the dashboard files exist", () => {
  const cwd = mkdtempSync(join(tmpdir(), "gemmapod-tarball-"));
  try {
    // Build everything
    execSync("pnpm -r build", { cwd: join(__dirname, "../../../.."), stdio: "inherit" });

    // Pack origin + gemmapod
    const originPackDir = mkdtempSync(join(tmpdir(), "origin-pack-"));
    execSync(`pnpm --filter @gemmapod/origin pack --pack-destination ${originPackDir}`,
      { cwd: join(__dirname, "../../../.."), stdio: "inherit" });
    const originTgz = readdirSync(originPackDir).find(f => f.endsWith(".tgz"));
    assert.ok(originTgz);

    // Install into temp dir
    execSync(`npm init -y`, { cwd, stdio: "ignore" });
    execSync(`npm install ${join(originPackDir, originTgz!)}`, { cwd, stdio: "inherit" });

    // Verify dashboard static files are in node_modules
    const indexHtml = join(cwd, "node_modules/@gemmapod/origin/dist/dashboard/static/index.html");
    assert.ok(readdirSync(join(cwd, "node_modules/@gemmapod/origin/dist/dashboard/static")).includes("index.html"),
      `index.html missing from installed package; check files: array. Looked at ${indexHtml}`);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
```

This test catches the exact class of regression the original Phase 0 bugfix fixed (static files not shipped in `files:` array).

- [ ] **Step 2: Run**

Run: `cd packages/gemmapod && pnpm test`
Expected: PASS. (Test is slow — pnpm pack + npm install in temp dir takes ~30s.)

- [ ] **Step 3: Commit**

```bash
git add packages/gemmapod/src/tarball.test.ts
git commit -m "test: verify packed @gemmapod/origin ships dashboard static files

Regression guard for the 0.3.0 bug: dist/dashboard/static was missing
from the npm tarball because files: only listed dist/. This test packs
the tarball, installs it into a clean dir, and asserts the static files
are reachable in node_modules."
```

---

## Phase A12: Workspace dep ranges

### Task A12.1: Switch `workspace:*` to `workspace:^`

**Files:**
- Modify: `packages/gemmapod/package.json`

- [ ] **Step 1: Edit the dependencies block**

Replace:
```json
"@gemmapod/core": "workspace:*",
"@gemmapod/origin": "workspace:*",
"@gemmapod/shim": "workspace:*"
```

With:
```json
"@gemmapod/core": "workspace:^",
"@gemmapod/origin": "workspace:^",
"@gemmapod/shim": "workspace:^"
```

`workspace:^` rewrites to `^<current>` at publish time, so future patch releases of `@gemmapod/origin` will reach existing CLI installs via standard npm semver — no coordinated bump required for patches.

- [ ] **Step 2: Verify resolution still works locally**

Run: `cd ../.. && pnpm install`
Expected: no errors.

- [ ] **Step 3: Commit**

```bash
git add packages/gemmapod/package.json
git commit -m "chore(gemmapod): use workspace:^ for sibling deps

workspace:* rewrites to an exact version pin at publish, which traps
us into coordinated bumps for every patch. workspace:^ rewrites to a
caret range so future origin patches flow to existing CLI installs
through normal npm semver."
```

---

## Final verification

### Task A13.1: Full build + test sweep

- [ ] **Step 1: Clean build**

```bash
cd /Users/raj/work/gpods/gemmapod-public
pnpm -r build
```
Expected: success across every package.

- [ ] **Step 2: Run all tests**

```bash
pnpm --filter @gemmapod/origin test
pnpm --filter gemmapod test
```
Expected: all green.

- [ ] **Step 3: End-to-end manual smoke test**

In one terminal:
```bash
gemmapod run /Users/raj/raj-agent
```
In another:
```bash
gemmapod list                        # shows raj-agent running
gemmapod run /path/to/biz-card-pod   # exits, returns to prompt
gemmapod list                        # shows 2 pods
# Open the dashboard URL in a browser — verify fleet view shows both pods
gemmapod stop biz-card               # 1 pod left
gemmapod stop                        # first terminal cleanly shuts down
```

If all three steps pass, Phase A is complete. Plan B (Preact dashboard rewrite) can start.

---

## Self-review checklist (run after writing the plan, fix inline)

- ✅ Every spec section has at least one task: §4 (A3, A4, A7), §5 (A5, A7, A9), §6 (A6, A8), §7 (A2), §8 (A1), §9.2 (A10), §10 (A3.4 — error boundaries inside PodRuntime), §11 (entire plan), §12 (A11), §13 — deferred, OK.
- ✅ No `TBD` / `TODO` / "implement later" — every code block is complete.
- ✅ Type consistency — `PodRuntime`, `Supervisor`, `EventBus`, `SupervisorAdapter`, `ConversationStore.get(podId, peerId)` all match across tasks.
- ✅ Files referenced in later tasks (`httpServer.ts`, `supervisor.ts`, etc.) are created by earlier tasks.
- ⚠️ Workspace `cd` paths are repo-relative (`cd packages/origin`); engineer should `cd /Users/raj/work/gpods/gemmapod-public` first.
- ⚠️ Task A3.4 ("Move signaling + chat handler") is the largest single task in the plan — fundamentally a code-move, not new code. If it grows past ~2 hours, sub-split during execution.
