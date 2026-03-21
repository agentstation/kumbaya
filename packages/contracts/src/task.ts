/**
 * Task — a unit of work that can be assigned to an agent.
 *
 * Tasks are created by the PM or tech lead agent via decomposition,
 * then assigned to specialist agents. They flow through a lifecycle
 * and can have dependencies on other tasks.
 */

import type { RoleId } from "./role.js";

export interface Task {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly status: TaskStatus;
  /** Which role category should handle this task */
  readonly targetRole: RoleId;
  /** Agent ID assigned to this task (set by orchestrator) */
  readonly assignedAgent?: string | undefined;
  /** Parent task ID (for decomposed subtasks) */
  readonly parentId?: string | undefined;
  /** Task IDs that must complete before this one can start */
  readonly blockedBy: readonly string[];
  /** Task IDs that this task blocks */
  readonly blocks: readonly string[];
  /** Task categories for router matching */
  readonly categories: readonly string[];
  /** Output/result from the agent when completed */
  readonly result?: TaskResult | undefined;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export type TaskStatus =
  | "pending"
  | "assigned"
  | "in_progress"
  | "in_review"
  | "completed"
  | "failed"
  | "cancelled";

export interface TaskResult {
  readonly summary: string;
  /** Files that were created or modified */
  readonly filesChanged?: readonly string[];
  /** Whether the reviewer approved the output */
  readonly approved?: boolean;
  /** Review feedback if not approved */
  readonly reviewFeedback?: string;
}

/** Request to create a new task (typically from PM agent) */
export interface CreateTaskRequest {
  readonly title: string;
  readonly description: string;
  readonly targetRole: RoleId;
  readonly categories: readonly string[];
  readonly parentId?: string;
  readonly blockedBy?: readonly string[];
}
