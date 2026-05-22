import { readDiscovery, isReachable, releaseDiscovery, type DiscoveryRecord } from "@gemmapod/host/discovery";

export async function findLiveSupervisor(): Promise<DiscoveryRecord | null> {
  const rec = readDiscovery();
  if (!rec) return null;
  if (await isReachable(rec)) return rec;
  releaseDiscovery();
  return null;
}
