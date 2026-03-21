/**
 * StaticRouter — routes tasks to harness+model based on capability profiles.
 *
 * Uses the default capability profiles to score each available harness
 * against the task's categories and pick the best match.
 */

import type {
  HarnessCapabilityProfile,
  HarnessKind,
  Router,
  RoutingContext,
  RoutingDecision,
} from "@kumbaya/contracts";
import { DEFAULT_CAPABILITY_PROFILES } from "@kumbaya/contracts";

export class StaticRouter implements Router {
  private profiles: HarnessCapabilityProfile[] = [
    ...DEFAULT_CAPABILITY_PROFILES,
  ];

  async route(ctx: RoutingContext): Promise<RoutingDecision> {
    const candidates = this.profiles.filter((p) =>
      ctx.availableHarnesses.includes(p.harness),
    );

    if (candidates.length === 0) {
      throw new Error(
        `No harness available for categories: ${ctx.taskCategories.join(", ")}`,
      );
    }

    // Score each candidate by averaging strength scores for the task categories
    const scored = candidates.map((profile) => {
      const scores = ctx.taskCategories.map(
        (cat) => profile.strengths[cat] ?? 0.5,
      );
      const avgScore =
        scores.length > 0
          ? scores.reduce((a, b) => a + b, 0) / scores.length
          : 0.5;
      return { profile, score: avgScore };
    });

    // Sort by score descending
    scored.sort((a, b) => b.score - a.score);

    const best = scored[0]!;
    const reasoning = buildReasoning(best.profile, ctx, best.score);

    return {
      harness: best.profile.harness,
      model: best.profile.model,
      confidence: best.score,
      reasoning,
    };
  }

  registerProfile(profile: HarnessCapabilityProfile): void {
    // Replace existing profile for same harness+model, or add new
    const idx = this.profiles.findIndex(
      (p) => p.harness === profile.harness && p.model === profile.model,
    );
    if (idx >= 0) {
      this.profiles[idx] = profile;
    } else {
      this.profiles.push(profile);
    }
  }

  getProfiles(): readonly HarnessCapabilityProfile[] {
    return this.profiles;
  }
}

function buildReasoning(
  profile: HarnessCapabilityProfile,
  ctx: RoutingContext,
  score: number,
): string {
  const strengths = ctx.taskCategories
    .map((cat) => `${cat}: ${((profile.strengths[cat] ?? 0.5) * 100).toFixed(0)}%`)
    .join(", ");
  return `Selected ${profile.harness}/${profile.model} (score: ${(score * 100).toFixed(0)}%) for role "${ctx.role}" with categories [${strengths}]`;
}
