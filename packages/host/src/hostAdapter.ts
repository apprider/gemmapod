import type { ConversationStore } from "./conversationStore.js";
import type { EventEnvelope } from "./events.js";

export interface HostAdapter {
  readonly ollamaUrl: string;
  readonly apiKey?: string;
  emitEvent(env: EventEnvelope): void;
  conversationStore(): ConversationStore;
}
