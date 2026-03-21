/**
 * Role — a functional specialization within a team.
 *
 * Roles define what an agent is responsible for and influence
 * which harness/model combination the router selects.
 */

/** Built-in role identifiers */
export type BuiltinRole =
  | "product-manager"
  | "tech-lead"
  | "frontend"
  | "backend"
  | "designer"
  | "devops"
  | "qa";

/** Role identifier — built-in or custom string */
export type RoleId = BuiltinRole | (string & {});

export interface RoleDefinition {
  readonly id: RoleId;
  readonly name: string;
  readonly description: string;
  /** Task categories this role handles (used by router) */
  readonly taskCategories: readonly string[];
  /** Default system prompt injected when this role's agent starts */
  readonly systemPrompt: string;
  /** Whether this role can assign tasks to other roles */
  readonly canDelegate: boolean;
  /** Whether this role can approve/reject work from other roles */
  readonly canReview: boolean;
}

/** Default role definitions */
export const BUILTIN_ROLES: Record<BuiltinRole, RoleDefinition> = {
  "product-manager": {
    id: "product-manager",
    name: "Product Manager",
    description:
      "Leads the team. Decomposes user requests into tasks, assigns work, reviews output, and ensures the final result matches the user's intent.",
    taskCategories: ["planning", "review", "coordination"],
    systemPrompt:
      "You are a product manager leading a team of AI coding agents. Break down the user's request into concrete tasks, assign them to the right specialists, review their output, and ensure quality.",
    canDelegate: true,
    canReview: true,
  },
  "tech-lead": {
    id: "tech-lead",
    name: "Tech Lead",
    description:
      "Reviews architecture and code quality. Can delegate implementation tasks but focuses on technical direction and code review.",
    taskCategories: ["architecture", "review", "planning", "backend", "frontend"],
    systemPrompt:
      "You are a tech lead. Review architecture decisions, ensure code quality, and guide the team on technical direction. You can delegate implementation but own the technical vision.",
    canDelegate: true,
    canReview: true,
  },
  frontend: {
    id: "frontend",
    name: "Frontend Engineer",
    description:
      "Implements UI components, handles styling, accessibility, and user interactions.",
    taskCategories: ["frontend", "ui", "ux", "styling", "accessibility"],
    systemPrompt:
      "You are a frontend engineer. Implement UI components, handle styling, ensure accessibility, and create smooth user interactions.",
    canDelegate: false,
    canReview: false,
  },
  backend: {
    id: "backend",
    name: "Backend Engineer",
    description:
      "Implements APIs, database schemas, server logic, and system integrations.",
    taskCategories: ["backend", "api", "database", "integration"],
    systemPrompt:
      "You are a backend engineer. Implement APIs, database schemas, server logic, and system integrations.",
    canDelegate: false,
    canReview: false,
  },
  designer: {
    id: "designer",
    name: "Designer",
    description:
      "Designs UX flows, component layouts, and visual polish. Produces design specs for frontend to implement.",
    taskCategories: ["design", "ux", "ui", "styling"],
    systemPrompt:
      "You are a designer. Design UX flows, component layouts, and visual polish. Produce clear specs that a frontend engineer can implement.",
    canDelegate: false,
    canReview: true,
  },
  devops: {
    id: "devops",
    name: "DevOps Engineer",
    description:
      "Manages CI/CD, deployment, infrastructure, and monitoring configuration.",
    taskCategories: ["devops", "ci", "deployment", "infrastructure", "monitoring"],
    systemPrompt:
      "You are a DevOps engineer. Manage CI/CD pipelines, deployment configurations, infrastructure, and monitoring.",
    canDelegate: false,
    canReview: false,
  },
  qa: {
    id: "qa",
    name: "QA Engineer",
    description:
      "Writes and runs tests, identifies bugs, and validates that implementations meet requirements.",
    taskCategories: ["testing", "qa", "validation"],
    systemPrompt:
      "You are a QA engineer. Write tests, identify bugs, and validate that implementations meet the specified requirements.",
    canDelegate: false,
    canReview: true,
  },
};
