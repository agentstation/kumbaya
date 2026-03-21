/**
 * @kumbaya/contracts — core domain types for multi-agent orchestration.
 *
 * These types define the communication contract between all parts
 * of the kumbaya system: agents, harnesses, teams, tasks, channels,
 * and the router.
 */

export type {
  AgentConfig,
  AgentState,
  AgentStatus,
} from "./agent.js";

export type {
  Channel,
  ChannelBus,
  ChannelMessage,
  ChannelMessageType,
} from "./channel.js";

export type {
  HarnessAdapter,
  HarnessArtifact,
  HarnessCapabilityProfile,
  HarnessKind,
  HarnessMessage,
  HarnessSession,
  SessionStatus,
  StartSessionOpts,
} from "./harness.js";

export type {
  BuiltinRole,
  RoleDefinition,
  RoleId,
} from "./role.js";
export { BUILTIN_ROLES } from "./role.js";

export type {
  Router,
  RoutingContext,
  RoutingDecision,
} from "./router.js";
export { DEFAULT_CAPABILITY_PROFILES } from "./router.js";

export type {
  CreateTaskRequest,
  Task,
  TaskResult,
  TaskStatus,
} from "./task.js";

export type {
  CreateTeamRequest,
  TeamConfig,
  TeamState,
  TeamStatus,
} from "./team.js";
