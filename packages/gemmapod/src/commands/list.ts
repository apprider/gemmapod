import { printAgentsTable } from "../lib/agentRegistry.js";

export async function listCommand(): Promise<void> {
  printAgentsTable();
}
