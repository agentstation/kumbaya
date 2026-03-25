/**
 * TaskManager — manages task lifecycle and assignment.
 *
 * Tracks tasks from creation through assignment, execution,
 * review, and completion. Handles dependency resolution so
 * blocked tasks only start when their dependencies are met.
 */

import type {
  CreateTaskRequest,
  Task,
  TaskResult,
  TaskStatus,
} from "@kumbaya/contracts";

export class TaskManager {
  private tasks = new Map<string, Task>();
  private nextId = 1;

  create(request: CreateTaskRequest): Task {
    const id = `task-${this.nextId++}`;
    const now = Date.now();

    const task: Task = {
      id,
      title: request.title,
      description: request.description,
      status: "pending",
      targetRole: request.targetRole,
      parentId: request.parentId,
      blockedBy: request.blockedBy ?? [],
      blocks: [],
      categories: [...request.categories],
      createdAt: now,
      updatedAt: now,
    };

    this.tasks.set(id, task);

    // Update reverse dependencies
    for (const blockerId of task.blockedBy) {
      const blocker = this.tasks.get(blockerId);
      if (blocker) {
        this.tasks.set(blockerId, {
          ...blocker,
          blocks: [...blocker.blocks, id],
          updatedAt: now,
        });
      }
    }

    return task;
  }

  get(id: string): Task | undefined {
    return this.tasks.get(id);
  }

  list(): readonly Task[] {
    return [...this.tasks.values()];
  }

  /** Get tasks that are ready to be assigned (no unmet dependencies) */
  getReady(): readonly Task[] {
    return [...this.tasks.values()].filter(
      (t) =>
        t.status === "pending" &&
        t.blockedBy.every((depId) => {
          const dep = this.tasks.get(depId);
          return dep?.status === "completed";
        }),
    );
  }

  /** Get tasks assigned to a specific agent */
  getByAgent(agentId: string): readonly Task[] {
    return [...this.tasks.values()].filter(
      (t) => t.assignedAgent === agentId,
    );
  }

  /** Assign a task to an agent */
  assign(taskId: string, agentId: string): Task {
    return this.updateTask(taskId, {
      status: "assigned",
      assignedAgent: agentId,
    });
  }

  /** Mark a task as in progress */
  start(taskId: string): Task {
    return this.updateTask(taskId, { status: "in_progress" });
  }

  /** Submit a task for review */
  submitForReview(taskId: string, result: TaskResult): Task {
    return this.updateTask(taskId, { status: "in_review", result });
  }

  /** Complete a task (after review approval) */
  complete(taskId: string, result?: TaskResult): Task {
    const existing = this.tasks.get(taskId);
    return this.updateTask(taskId, {
      status: "completed",
      result: result ?? existing?.result,
    });
  }

  /** Fail a task */
  fail(taskId: string, reason: string): Task {
    return this.updateTask(taskId, {
      status: "failed",
      result: { summary: reason },
    });
  }

  /** Add a dependency between two tasks */
  addDependency(taskId: string, blockerTaskId: string): void {
    const task = this.tasks.get(taskId);
    const blocker = this.tasks.get(blockerTaskId);
    if (!task || !blocker) return;
    this.tasks.set(taskId, {
      ...task,
      blockedBy: [...task.blockedBy, blockerTaskId],
      updatedAt: Date.now(),
    });
    this.tasks.set(blockerTaskId, {
      ...blocker,
      blocks: [...blocker.blocks, taskId],
      updatedAt: Date.now(),
    });
  }

  /** Cancel a task */
  cancel(taskId: string): Task {
    return this.updateTask(taskId, { status: "cancelled" });
  }

  private updateTask(
    id: string,
    updates: {
      status?: TaskStatus;
      assignedAgent?: string | undefined;
      result?: TaskResult | undefined;
    },
  ): Task {
    const existing = this.tasks.get(id);
    if (!existing) {
      throw new Error(`Task not found: ${id}`);
    }

    const updated: Task = {
      ...existing,
      ...updates,
      updatedAt: Date.now(),
    };

    this.tasks.set(id, updated);
    return updated;
  }
}
