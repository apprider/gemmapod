import { tool } from "ai";
import { z } from "zod";
import type { VerifiedPodManifest } from "../../toolRuntime.js";

/**
 * Build AI SDK tools from a signed pod manifest.
 * Manifest tools are declared by the pod owner and signed in the manifest.
 */
export function buildManifestTools(
  manifest: VerifiedPodManifest | null,
  toolRuntime: { run(call: { id: string; function: { name: string; arguments?: string | Record<string, unknown> } }): Promise<string> },
): Record<string, any> {
  if (!manifest?.tools?.length) return {};

  const tools: Record<string, any> = {};

  for (const manifestTool of manifest.tools) {
    const toolId = manifestTool.name;
    tools[toolId] = tool<any, any>({
      description: manifestTool.description,
      inputSchema: z.object({
        args: z.record(z.unknown()).optional().describe("Arguments for the tool call"),
      }),
      execute: async ({ args }: { args?: Record<string, unknown> }) => {
        const result = await toolRuntime.run({
          id: `call_${Date.now()}`,
          function: {
            name: toolId,
            arguments: args ?? {},
          },
        });
        return { result };
      },
    });
  }

  return tools;
}
