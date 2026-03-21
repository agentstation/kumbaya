/**
 * Channel — inter-agent communication.
 *
 * Agents communicate through typed messages on channels.
 * This is the back-and-forth conversation between agents
 * that the user saw manually (Claude ↔ Codex reviewing
 * each other's plans and code).
 */

export interface ChannelMessage {
  readonly id: string;
  readonly channelId: string;
  readonly fromAgent: string;
  readonly toAgent: string;
  readonly type: ChannelMessageType;
  readonly content: string;
  /** Structured payload for machine-readable data */
  readonly payload?: unknown;
  readonly timestamp: number;
}

export type ChannelMessageType =
  | "task_assignment"    // PM assigns a task to a specialist
  | "task_update"        // Agent reports progress on a task
  | "task_complete"      // Agent reports task completion
  | "review_request"     // Agent requests review of their work
  | "review_feedback"    // Reviewer provides feedback
  | "question"           // Agent asks another agent a question
  | "answer"             // Agent answers a question
  | "plan_proposal"      // Agent proposes a plan for discussion
  | "plan_feedback"      // Agent provides feedback on a plan
  | "handoff"            // Agent hands work to another agent
  | "broadcast";         // Message to all agents in the team

export interface Channel {
  readonly id: string;
  readonly teamId: string;
  /** Agent IDs participating in this channel */
  readonly participants: readonly string[];
  readonly messages: readonly ChannelMessage[];
  readonly createdAt: number;
}

/**
 * ChannelBus — the pub/sub interface for inter-agent messaging.
 * Implemented by the orchestrator to route messages between agents.
 */
export interface ChannelBus {
  /** Send a message from one agent to another */
  send(msg: Omit<ChannelMessage, "id" | "timestamp">): Promise<ChannelMessage>;

  /** Broadcast a message to all agents in a team */
  broadcast(
    teamId: string,
    fromAgent: string,
    content: string,
    type?: ChannelMessageType,
  ): Promise<ChannelMessage>;

  /** Subscribe to messages for a specific agent */
  subscribe(
    agentId: string,
    handler: (msg: ChannelMessage) => void,
  ): () => void;

  /** Get message history for a channel */
  history(channelId: string): Promise<readonly ChannelMessage[]>;
}
