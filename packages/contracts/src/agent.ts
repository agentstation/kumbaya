/**
 * Agent — an instance combining a role + harness + model.
 *
 * An agent is the atomic unit of work in kumbaya. It has a role
 * (what it does), a harness (which tool it uses), and a model
 * (which AI model powers it).
 */

import type { HarnessKind } from "./harness.js";
import type { RoleId } from "./role.js";

export interface AgentConfig {
  readonly id: string;
  readonly name: string;
  readonly role: RoleId;
  readonly harness: HarnessKind;
  /** Model identifier (harness-specific, e.g. "claude-opus-4-6", "o3") */
  readonly model: string;
  /** Additional system prompt to append to the role's default */
  readonly additionalPrompt?: string;
}

export type AgentStatus =
  | "idle"
  | "working"
  | "waiting"      // waiting for another agent's output
  | "reviewing"    // reviewing another agent's work
  | "error"
  | "stopped";

export interface AgentState {
  readonly config: AgentConfig;
  readonly status: AgentStatus;
  readonly currentTaskId?: string | undefined;
  readonly sessionId?: string | undefined;
  /** Timestamp of last activity */
  readonly lastActivity: number;
}
