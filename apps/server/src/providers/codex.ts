/**
 * Codex harness adapter.
 *
 * Spawns `codex` CLI processes and communicates via JSON output.
 * Codex excels at code review, architecture, and backend tasks.
 */

import { spawn, type ChildProcess } from "node:child_process";
import type {
  HarnessAdapter,
  HarnessMessage,
  HarnessSession,
  SessionStatus,
  StartSessionOpts,
} from "@kumbaya/contracts";

export class CodexAdapter implements HarnessAdapter {
  readonly kind = "codex" as const;
  private sessions = new Map<string, CodexSession>();
  private nextId = 1;

  async startSession(opts: StartSessionOpts): Promise<HarnessSession> {
    const id = `codex-${this.nextId++}`;
    const session = new CodexSession(id, opts);
    this.sessions.set(id, session);
    return session;
  }

  async listSessions(): Promise<readonly HarnessSession[]> {
    return [...this.sessions.values()];
  }
}

class CodexSession implements HarnessSession {
  readonly harness = "codex" as const;
  status: SessionStatus = "ready";
  private process: ChildProcess | null = null;

  constructor(
    readonly id: string,
    private readonly opts: StartSessionOpts,
  ) {}

  async *send(prompt: string): AsyncIterable<HarnessMessage> {
    this.status = "running";

    const args = ["--quiet"];
    if (this.opts.model) {
      args.push("--model", this.opts.model);
    }
    args.push(prompt);

    const proc = spawn("codex", args, {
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
        throw new Error(`codex exited with code ${exitCode}: ${stderr || stdout}`);
      }

      if (stdout.trim()) {
        yield {
          id: `${this.id}-msg-${Date.now()}`,
          role: "assistant",
          content: stdout,
          timestamp: Date.now(),
        };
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
