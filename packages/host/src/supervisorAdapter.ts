import type { ConversationStore } from "./conversationStore.js";
import type { EventEnvelope } from "./events.js";

export interface SupervisorAdapter {
  readonly ollamaUrl: string;
  emitEvent(env: EventEnvelope): void;
  conversationStore(): ConversationStore;
}
