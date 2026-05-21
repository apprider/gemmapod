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
  return `${podId}\0${peerId}`;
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
