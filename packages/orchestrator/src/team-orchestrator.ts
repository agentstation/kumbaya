/**
 * TeamOrchestrator — coordinates a team of agents working together.
 *
 * This is the core engine that:
 * 1. Receives a user request
 * 2. Passes it to the lead agent for decomposition
 * 3. Routes subtasks to the best harness+model via the router
 * 4. Manages agent sessions and inter-agent communication
 * 5. Drives the review cycle (specialist completes → reviewer approves/rejects)
 *
 * Think of it as automating what the user did manually:
 * "Codex reviews Claude's plan, Claude revises, Codex approves"
 */

import type {
  AgentConfig,
  AgentState,
  ChannelBus,
  CreateTaskRequest,
  HarnessAdapter,
  HarnessKind,
  HarnessSession,
  Router,
  RoutingContext,
  Task,
  TeamConfig,
  TeamState,
  TeamStatus,
} from "@kumbaya/contracts";
import { BUILTIN_ROLES } from "@kumbaya/contracts";

import type { TaskManager } from "./task-manager.js";
import type { InMemoryChannelBus } from "./channel-bus.js";

export interface TeamOrchestratorDeps {
  readonly harnesses: Map<HarnessKind, HarnessAdapter>;
  readonly router: Router;
  readonly taskManager: TaskManager;
  readonly channelBus: InMemoryChannelBus;
}

export class TeamOrchestrator {
  private teamState: TeamState;
  private sessions = new Map<string, HarnessSession>();
  private agentStates = new Map<string, AgentState>();

  constructor(
    private readonly config: TeamConfig,
    private readonly deps: TeamOrchestratorDeps,
  ) {
    this.teamState = {
      config,
      status: "idle",
      agents: config.agents.map((a) => ({
        config: a,
        status: "idle",
        lastActivity: Date.now(),
      })),
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    // Initialize agent states
    for (const agent of config.agents) {
      this.agentStates.set(agent.id, {
        config: agent,
        status: "idle",
        lastActivity: Date.now(),
      });
    }
  }

  get state(): TeamState {
    return this.teamState;
  }

  /**
   * Execute a user request end-to-end.
   *
   * Flow:
   * 1. Send the request to the lead agent
   * 2. Lead decomposes into tasks (via channel messages)
   * 3. Router assigns harness+model for each task
   * 4. Specialists execute tasks
   * 5. Reviewers approve or send back for revision
   * 6. Lead compiles final result
   */
  async execute(userRequest: string): Promise<string> {
    this.updateTeamStatus("planning");

    const lead = this.config.agents.find(
      (a) => a.id === this.config.leadAgentId,
    );
    if (!lead) {
      throw new Error(`Lead agent not found: ${this.config.leadAgentId}`);
    }

    // Step 1: Send request to lead for decomposition
    const leadSession = await this.ensureSession(lead);
    const decompositionPrompt = buildDecompositionPrompt(
      userRequest,
      this.config.agents,
    );

    let planResponse = "";
    for await (const msg of leadSession.send(decompositionPrompt)) {
      planResponse += msg.content;
    }

    // Step 2: Parse tasks from lead's response
    const parsedTasks = parseTasksFromResponse(planResponse);
    const tasks: Task[] = [];

    for (const parsed of parsedTasks) {
      const task = this.deps.taskManager.create(parsed.req);
      tasks.push(task);
    }

    // Wire up dependencies by index (task numbers are 1-based in the response)
    for (let i = 0; i < parsedTasks.length; i++) {
      for (const depIdx of parsedTasks[i]!.dependsOnIndices) {
        if (depIdx >= 0 && depIdx < tasks.length) {
          this.deps.taskManager.addDependency(tasks[i]!.id, tasks[depIdx]!.id);
        }
      }
    }

    // Step 3: Execute tasks (respecting dependencies)
    this.updateTeamStatus("working");
    await this.executeTasks(tasks);

    // Step 4: Lead compiles final summary
    this.updateTeamStatus("reviewing");
    const summaryPrompt = buildSummaryPrompt(
      userRequest,
      this.deps.taskManager.list(),
    );

    let summary = "";
    for await (const msg of leadSession.send(summaryPrompt)) {
      summary += msg.content;
    }

    this.updateTeamStatus("completed");
    return summary;
  }

  /** Execute tasks in dependency order, parallelizing where possible */
  private async executeTasks(tasks: Task[]): Promise<void> {
    const maxIterations = tasks.length * 3; // prevent infinite loops
    let iterations = 0;

    while (iterations++ < maxIterations) {
      const ready = this.deps.taskManager.getReady();
      if (ready.length === 0) {
        // Check if all tasks are done
        const allDone = this.deps.taskManager
          .list()
          .every((t) =>
            t.status === "completed" ||
            t.status === "failed" ||
            t.status === "cancelled",
          );
        if (allDone) break;

        // Some tasks still pending but blocked — wait briefly
        await new Promise((r) => setTimeout(r, 100));
        continue;
      }

      // Mark all ready tasks as assigned BEFORE dispatching to prevent double-execution
      for (const task of ready) {
        this.deps.taskManager.assign(task.id, "pending-assignment");
      }

      // Execute all ready tasks in parallel
      await Promise.all(ready.map((task) => this.executeTask(task)));
    }
  }

  /** Execute a single task: route → assign → run → review */
  private async executeTask(task: Task): Promise<void> {
    // Route to best harness+model
    const routingCtx: RoutingContext = {
      role: task.targetRole,
      taskCategories: [...task.categories],
      taskDescription: task.description,
      availableHarnesses: [...this.deps.harnesses.keys()],
    };

    const decision = await this.deps.router.route(routingCtx);

    // Find or create an agent for this task
    const agent = this.findAgentForTask(task, decision.harness, decision.model);
    if (!agent) {
      this.deps.taskManager.fail(
        task.id,
        `No agent available for role ${task.targetRole}`,
      );
      return;
    }

    // Assign and start
    this.deps.taskManager.assign(task.id, agent.id);
    this.deps.taskManager.start(task.id);
    this.updateAgentStatus(agent.id, "working", task.id);

    // Notify via channel
    await this.deps.channelBus.send({
      channelId: `${this.config.id}-${agent.id}`,
      fromAgent: this.config.leadAgentId,
      toAgent: agent.id,
      type: "task_assignment",
      content: `Task: ${task.title}\n\n${task.description}`,
      payload: { taskId: task.id, routing: decision },
    });

    // Execute the task
    try {
      const session = await this.ensureSession(agent);
      const prompt = buildTaskPrompt(task);

      let result = "";
      for await (const msg of session.send(prompt)) {
        result += msg.content;
      }

      // Complete the task
      this.deps.taskManager.complete(task.id, {
        summary: result,
      });

      // Report completion
      await this.deps.channelBus.send({
        channelId: `${this.config.id}-${agent.id}`,
        fromAgent: agent.id,
        toAgent: this.config.leadAgentId,
        type: "task_complete",
        content: result,
        payload: { taskId: task.id },
      });
    } catch (error) {
      const errMsg =
        error instanceof Error ? error.message : String(error);
      this.deps.taskManager.fail(task.id, errMsg);
    } finally {
      this.updateAgentStatus(agent.id, "idle");
    }
  }

  /** Find an agent matching the required role and harness */
  private findAgentForTask(
    task: Task,
    harness: HarnessKind,
    _model: string,
  ): AgentConfig | undefined {
    // Prefer an agent with exact role + harness match
    const exact = this.config.agents.find(
      (a) =>
        a.role === task.targetRole &&
        a.harness === harness &&
        this.agentStates.get(a.id)?.status === "idle",
    );
    if (exact) return exact;

    // Fall back to any idle agent with the right role
    // Do NOT fall back to any random agent — that would misassign work
    return this.config.agents.find(
      (a) =>
        a.role === task.targetRole &&
        this.agentStates.get(a.id)?.status === "idle",
    );
  }

  /** Start or reuse a harness session for an agent */
  private async ensureSession(
    agent: AgentConfig,
  ): Promise<HarnessSession> {
    const existing = this.sessions.get(agent.id);
    if (existing && existing.status === "ready") {
      return existing;
    }

    const adapter = this.deps.harnesses.get(agent.harness);
    if (!adapter) {
      throw new Error(`No adapter for harness: ${agent.harness}`);
    }

    const role = BUILTIN_ROLES[agent.role as keyof typeof BUILTIN_ROLES];
    const systemPrompt = [
      role?.systemPrompt ?? "",
      agent.additionalPrompt ?? "",
    ]
      .filter(Boolean)
      .join("\n\n");

    const session = await adapter.startSession({
      cwd: this.config.cwd,
      model: agent.model,
      systemPrompt,
    });

    this.sessions.set(agent.id, session);
    return session;
  }

  private updateTeamStatus(status: TeamStatus): void {
    this.teamState = {
      ...this.teamState,
      status,
      updatedAt: Date.now(),
    };
  }

  private updateAgentStatus(
    agentId: string,
    status: AgentState["status"],
    taskId?: string,
  ): void {
    const current = this.agentStates.get(agentId);
    if (current) {
      this.agentStates.set(agentId, {
        ...current,
        status,
        currentTaskId: taskId,
        lastActivity: Date.now(),
      });
    }
  }

  /** Stop all sessions and clean up */
  async shutdown(): Promise<void> {
    for (const session of this.sessions.values()) {
      try {
        await session.stop();
      } catch {
        // best-effort cleanup
      }
    }
    this.sessions.clear();
    this.updateTeamStatus("idle");
  }
}

// --- Prompt builders ---

function buildDecompositionPrompt(
  userRequest: string,
  agents: readonly AgentConfig[],
): string {
  const agentList = agents
    .map((a) => `- ${a.name} (${a.role}, ${a.harness}/${a.model})`)
    .join("\n");

  return `You are leading a team of AI agents. Decompose the following user request into concrete tasks.

## Your Team
${agentList}

## User Request
${userRequest}

## Instructions
Break this into specific, actionable tasks. For each task, specify:
1. A clear title
2. A detailed description of what to do
3. The target role (who should do it)
4. Task categories (e.g. "frontend", "backend", "design")
5. Dependencies (which tasks must complete first)

Format each task as:
TASK: <title>
ROLE: <role-id>
CATEGORIES: <comma-separated>
DEPENDS: <comma-separated task numbers, or "none">
DESCRIPTION: <detailed description>
---`;
}

function buildTaskPrompt(task: Task): string {
  return `## Task: ${task.title}

${task.description}

Please complete this task. Be thorough and precise.`;
}

function buildSummaryPrompt(
  userRequest: string,
  tasks: readonly Task[],
): string {
  const taskSummaries = tasks
    .map(
      (t) =>
        `- [${t.status}] ${t.title}: ${t.result?.summary ?? "no result"}`,
    )
    .join("\n");

  return `The team has completed work on the following request:

## Original Request
${userRequest}

## Task Results
${taskSummaries}

Provide a concise summary of what was accomplished.`;
}

interface ParsedTask {
  req: CreateTaskRequest;
  dependsOnIndices: number[]; // 0-based indices
}

/**
 * Parse task definitions from the lead agent's decomposition response.
 * Expects the format produced by buildDecompositionPrompt.
 */
function parseTasksFromResponse(
  response: string,
): ParsedTask[] {
  const blocks = response.split("---").filter((b) => b.trim());
  const parsed: ParsedTask[] = [];

  for (const block of blocks) {
    const titleMatch = block.match(/TASK:\s*(.+)/);
    const roleMatch = block.match(/ROLE:\s*(.+)/);
    const categoriesMatch = block.match(/CATEGORIES:\s*(.+)/);
    const dependsMatch = block.match(/DEPENDS:\s*(.+)/);
    const descMatch = block.match(/DESCRIPTION:\s*([\s\S]+?)$/);

    if (titleMatch && roleMatch && descMatch) {
      const dependsRaw = dependsMatch ? dependsMatch[1]!.trim().toLowerCase() : "none";
      const dependsOnIndices: number[] = [];
      if (dependsRaw !== "none") {
        for (const s of dependsRaw.split(",")) {
          const n = parseInt(s.trim(), 10);
          if (!isNaN(n) && n > 0) {
            dependsOnIndices.push(n - 1); // Convert 1-based to 0-based
          }
        }
      }

      parsed.push({
        req: {
          title: titleMatch[1]!.trim(),
          targetRole: roleMatch[1]!.trim(),
          categories: categoriesMatch
            ? categoriesMatch[1]!.split(",").map((c) => c.trim())
            : [],
          description: descMatch[1]!.trim(),
        },
        dependsOnIndices,
      });
    }
  }

  return parsed;
}
