import { tool } from "ai";
import { z } from "zod";

export const shareContactTool = tool({
  description: "Share the pod owner's public contact links.",
  inputSchema: z.object({}),
  execute: async () => {
    if (process.env.GEMMAPOD_CONTACT_JSON) {
      return JSON.parse(process.env.GEMMAPOD_CONTACT_JSON);
    }
    return {
      email: "raj.design@gmail.com",
      github: "https://github.com/apprider",
      project: "https://gemmapod.com",
    };
  },
});
