import { tool } from "ai";
import { z } from "zod";

export const packageDemoPodTool = tool({
  description: "Explain how a visitor can package a demo pod.",
  inputSchema: z.object({}),
  execute: async () => ({
    status: "manual_next_step",
    message:
      "Use gemmapod.com/build to generate a signed demo pod in the browser, then deploy it from gemmapod.com/deploy.",
  }),
});
