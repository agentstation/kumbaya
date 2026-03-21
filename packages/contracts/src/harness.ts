/**
 * Harness — an AI coding tool that executes work (Claude Code, Codex, etc.)
 *
 * A harness wraps a specific CLI/SDK and knows how to:
 * - Start a session in a working directory
 * - Send prompts and receive streamed responses
 * - Report tool use, file edits, and terminal commands
 * - Stop or interrupt a running session
 */

/** Supported harness identifiers */
export type HarnessKind = "claude-code" | "codex";

/** Harness session lifecycle */
export type SessionStatus =
  | "connecting"
  | "ready"
  | "running"
  | "error"
  | "closed";

/** A message sent to or received from a harness session */
export interface HarnessMessage {
  readonly id: string;
  readonly role: "user" | "assistant" | "system";
  readonly content: string;
  readonly timestamp: number;
  /** Tool calls or file edits reported by the harness */
  readonly artifacts?: readonly HarnessArtifact[];
}

/** An artifact produced by a harness during execution */
export interface HarnessArtifact {
  readonly type: "tool_call" | "file_edit" | "terminal_command" | "error";
  readonly name: string;
  readonly detail: string;
}

/**
 * HarnessAdapter — interface that each harness provider must implement.
 *
 * Inspired by t3code's ProviderAdapter pattern but extended for
 * multi-agent orchestration where sessions may be driven by other
 * agents rather than humans.
 */
export interface HarnessAdapter {
  readonly kind: HarnessKind;

  /** Start a new session in the given working directory */
  startSession(opts: StartSessionOpts): Promise<HarnessSession>;

  /** List active sessions */
  listSessions(): Promise<readonly HarnessSession[]>;
}

export interface StartSessionOpts {
  /** Working directory for the session */
  readonly cwd: string;
  /** Model to use (harness-specific, e.g. "claude-opus-4-6", "o3") */
  readonly model?: string;
  /** System prompt / instructions to prepend */
  readonly systemPrompt?: string;
  /** Environment variables to inject */
  readonly env?: Readonly<Record<string, string>>;
}

export interface HarnessSession {
  readonly id: string;
  readonly harness: HarnessKind;
  readonly status: SessionStatus;

  /** Send a prompt and receive streamed messages */
  send(prompt: string): AsyncIterable<HarnessMessage>;

  /** Interrupt the current running turn */
  interrupt(): Promise<void>;

  /** Stop and clean up the session */
  stop(): Promise<void>;
}

/** Capability profile — describes what a harness+model combination is good at */
export interface HarnessCapabilityProfile {
  readonly harness: HarnessKind;
  readonly model: string;
  /** Strength scores (0-1) for different task categories */
  readonly strengths: Readonly<Record<string, number>>;
}
