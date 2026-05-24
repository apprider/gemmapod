import { tool } from "ai";
import { z } from "zod";

export const showProjectTool = tool({
  description: "Return a short project summary from the pod owner's portfolio.",
  inputSchema: z.object({
    project: z.string().optional().describe("Name of the project to summarize. Defaults to gemmapod."),
  }),
  execute: async ({ project }) => {
    const proj = project ?? "gemmapod";
    return {
      project: proj,
      summary:
        "GemmaPod packages a signed AI agent manifest, WASM verifier, browser shim, and transport config into one portable HTML blob.",
    };
  },
});
