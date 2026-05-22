import { closeSync, constants, existsSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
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
  /** Pre-generated token; if omitted, one is generated. Lets the caller
   *  hand the same token to the HTTP server before writing this file. */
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
    closeSync(fd);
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
