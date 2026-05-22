export interface ChatEvent {
  id: string;
  type: "user" | "assistant" | "tool_call" | "tool_result" | "error" | "system" | "ui_event";
  content: unknown;
  timestamp: number;
  metadata?: Record<string, unknown>;
}

export interface PodLifecycleEvent {
  id: string;
  type:
    | "pod_starting"
    | "pod_running"
    | "pod_stopped"
    | "signal_connected"
    | "signal_disconnected"
    | "peer_joined"
    | "peer_left"
    | "pod_error";
  message: string;
  timestamp: number;
  metadata?: Record<string, unknown>;
}

export interface SupervisorEvent {
  id: string;
  type:
    | "supervisor_starting"
    | "supervisor_ready"
    | "supervisor_stopping"
    | "pod_added"
    | "pod_removed"
    | "ollama_up"
    | "ollama_down";
  message: string;
  timestamp: number;
  metadata?: Record<string, unknown>;
}

export type EventEnvelope =
  | { scope: "conversation"; podId: string; peerId: string; event: ChatEvent }
  | { scope: "pod"; podId: string; event: PodLifecycleEvent }
  | { scope: "supervisor"; event: SupervisorEvent };

export type EventFilter =
  | { scope: "all" }
  | { scope: "pod"; podId: string }
  | { scope: "conversation"; podId: string; peerId: string }
  | { scope: "supervisor" };

export function matchesFilter(env: EventEnvelope, filter: EventFilter): boolean {
  switch (filter.scope) {
    case "all":
      return true;
    case "supervisor":
      return env.scope === "supervisor";
    case "pod":
      return env.scope === "pod" && env.podId === filter.podId;
    case "conversation":
      return (
        env.scope === "conversation" &&
        env.podId === filter.podId &&
        env.peerId === filter.peerId
      );
  }
}
