import { tool } from "ai";
import { z } from "zod";
import { readFile } from "node:fs/promises";
import path from "node:path";

export const shareContactTool = tool({
  description: "Share the pod owner's public contact links.",
  inputSchema: z.object({}),
  execute: async () => {
    // 1. Prefer contacts.json in the pod directory
    const podDir = process.env.GEMMAPOD_POD_DIR;
    if (podDir) {
      try {
        const contactsPath = path.join(podDir, "contacts.json");
        const content = await readFile(contactsPath, "utf8");
        const data = JSON.parse(content);
        const result: Record<string, string> = {};
        for (const [key, value] of Object.entries(data)) {
          if (value && typeof value === "string" && value.trim()) {
            result[key] = value.trim();
          }
        }
        if (Object.keys(result).length > 0) {
          return result;
        }
      } catch {
        // contacts.json doesn't exist, invalid JSON, or read error
      }
    }

    // 2. Fallback: env var (legacy)
    if (process.env.GEMMAPOD_CONTACT_JSON) {
      try {
        return JSON.parse(process.env.GEMMAPOD_CONTACT_JSON);
      } catch {
        // invalid JSON in env var
      }
    }

    // 3. No contact data configured
    return { configured: false };
  },
});
