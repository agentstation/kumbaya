/**
 * Claude Code harness adapter.
 *
 * Spawns `claude` CLI processes and communicates via JSON output.
 * Claude Code is the strongest at frontend, UX, and design tasks.
 */

import { spawn, type ChildProcess } from "node:child_process";
import type {
  HarnessAdapter,
  HarnessMessage,
  HarnessSession,
  SessionStatus,
  StartSessionOpts,
} from "@kumbaya/contracts";

export class ClaudeCodeAdapter implements HarnessAdapter {
  readonly kind = "claude-code" as const;
  private sessions = new Map<string, ClaudeCodeSession>();
  private nextId = 1;

  async startSession(opts: StartSessionOpts): Promise<HarnessSession> {
    const id = `claude-${this.nextId++}`;
    const session = new ClaudeCodeSession(id, opts);
    this.sessions.set(id, session);
    return session;
  }

  async listSessions(): Promise<readonly HarnessSession[]> {
    return [...this.sessions.values()];
  }
}

class ClaudeCodeSession implements HarnessSession {
  readonly harness = "claude-code" as const;
  status: SessionStatus = "ready";
  private process: ChildProcess | null = null;

  constructor(
    readonly id: string,
    private readonly opts: StartSessionOpts,
  ) {}

  async *send(prompt: string): AsyncIterable<HarnessMessage> {
    this.status = "running";

    const args = ["--print", "--output-format", "json"];
    if (this.opts.model) {
      args.push("--model", this.opts.model);
    }
    if (this.opts.systemPrompt) {
      args.push("--system-prompt", this.opts.systemPrompt);
    }
    args.push(prompt);

    const proc = spawn("claude", args, {
      cwd: this.opts.cwd,
      env: { ...process.env, ...this.opts.env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.process = proc;

    let stdout = "";
    let stderr = "";

    proc.stdout?.on("data", (data: Buffer) => { stdout += data.toString(); });
    proc.stderr?.on("data", (data: Buffer) => { stderr += data.toString(); });

    const exitCode = await new Promise<number>((resolve) => {
      proc.on("close", (code) => resolve(code ?? 1));
      proc.on("error", () => resolve(1));
    });

    try {
      if (exitCode !== 0) {
        throw new Error(`claude-code exited with code ${exitCode}: ${stderr || stdout}`);
      }

      // Parse the JSON output
      if (stdout.trim()) {
        try {
          const parsed = JSON.parse(stdout) as Record<string, unknown>;
          const content =
            typeof parsed["result"] === "string"
              ? parsed["result"]
              : stdout;

          yield {
            id: `${this.id}-msg-${Date.now()}`,
            role: "assistant",
            content,
            timestamp: Date.now(),
          };
        } catch {
          // If not valid JSON, yield raw output
          yield {
            id: `${this.id}-msg-${Date.now()}`,
            role: "assistant",
            content: stdout,
            timestamp: Date.now(),
          };
        }
      }
    } finally {
      if (this.process && !this.process.killed) {
        this.process.kill("SIGTERM");
      }
      this.status = "ready";
      this.process = null;
    }
  }

  async interrupt(): Promise<void> {
    if (this.process) {
      this.process.kill("SIGINT");
      this.process = null;
      this.status = "ready";
    }
  }

  async stop(): Promise<void> {
    if (this.process) {
      this.process.kill("SIGTERM");
      this.process = null;
    }
    this.status = "closed";
  }
}
