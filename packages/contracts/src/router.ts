/**
 * Router — decides which harness + model to use for a given task.
 *
 * This is kumbaya's core intelligence: given a task and its
 * categories, the router selects the best harness/model combination.
 * For example, Codex might be better for backend/review tasks while
 * Claude Code excels at frontend/UX work.
 */

import type { HarnessCapabilityProfile, HarnessKind } from "./harness.js";
import type { RoleId } from "./role.js";

/** A routing decision: which harness + model to use */
export interface RoutingDecision {
  readonly harness: HarnessKind;
  readonly model: string;
  /** Confidence score (0-1) in this routing decision */
  readonly confidence: number;
  /** Why this combination was selected */
  readonly reasoning: string;
}

/** Input context for making a routing decision */
export interface RoutingContext {
  readonly role: RoleId;
  readonly taskCategories: readonly string[];
  /** Free-text description of the task for semantic matching */
  readonly taskDescription: string;
  /** Which harnesses are currently available */
  readonly availableHarnesses: readonly HarnessKind[];
}

/**
 * Router interface — pluggable routing strategy.
 *
 * The default implementation uses static capability profiles,
 * but this can be replaced with learned routing based on
 * historical task outcomes.
 */
export interface Router {
  /** Select the best harness + model for a task */
  route(ctx: RoutingContext): Promise<RoutingDecision>;

  /** Register or update a capability profile */
  registerProfile(profile: HarnessCapabilityProfile): void;

  /** Get all registered profiles */
  getProfiles(): readonly HarnessCapabilityProfile[];
}

/**
 * Default routing rules — encodes the observed strengths
 * from manual multi-agent workflows.
 *
 * These are starting heuristics. Over time, kumbaya should
 * learn better routing from task outcomes.
 */
export const DEFAULT_CAPABILITY_PROFILES: readonly HarnessCapabilityProfile[] = [
  {
    harness: "claude-code",
    model: "claude-opus-4-6",
    strengths: {
      frontend: 0.95,
      ui: 0.95,
      ux: 0.95,
      design: 0.9,
      styling: 0.9,
      planning: 0.85,
      architecture: 0.85,
      backend: 0.8,
      api: 0.8,
      testing: 0.75,
    },
  },
  {
    harness: "codex",
    model: "gpt-5.4",
    strengths: {
      review: 0.95,
      architecture: 0.9,
      backend: 0.9,
      api: 0.85,
      testing: 0.85,
      planning: 0.85,
      database: 0.85,
      devops: 0.8,
      frontend: 0.7,
      ui: 0.65,
    },
  },
];
