/**
 * Team — a group of agents working together on a project.
 *
 * The user creates a team, assigns a lead (typically PM or tech lead),
 * and the lead orchestrates sub-agents to complete the work.
 */

import type { AgentConfig, AgentState } from "./agent.js";
import type { HarnessKind } from "./harness.js";
import type { RoleId } from "./role.js";

export interface TeamConfig {
  readonly id: string;
  readonly name: string;
  /** Working directory for this team's project */
  readonly cwd: string;
  /** The lead agent's ID — this agent coordinates the others */
  readonly leadAgentId: string;
  /** All agents in the team (including the lead) */
  readonly agents: readonly AgentConfig[];
}

export interface TeamState {
  readonly config: TeamConfig;
  readonly status: TeamStatus;
  readonly agents: readonly AgentState[];
  readonly createdAt: number;
  readonly updatedAt: number;
}

export type TeamStatus =
  | "idle"
  | "planning"     // lead is decomposing user request into tasks
  | "working"      // agents are executing tasks
  | "reviewing"    // lead is reviewing completed work
  | "completed"
  | "error";

/** Request to create a new team */
export interface CreateTeamRequest {
  readonly name: string;
  readonly cwd: string;
  /** Role + harness + model for the lead agent */
  readonly lead: {
    readonly role: RoleId;
    readonly harness: HarnessKind;
    readonly model: string;
  };
  /**
   * Sub-agents to include. If omitted, the lead will determine
   * which specialists are needed based on the first task.
   */
  readonly agents?: readonly {
    readonly role: RoleId;
    readonly harness?: HarnessKind;
    readonly model?: string;
  }[];
}
