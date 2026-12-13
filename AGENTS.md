# kumbaya

Multi-agent orchestration — teams of AI coding agents with roles, intelligent harness/model routing, and inter-agent communication.

## Quick Start

```bash
bun install          # install dependencies
bun run build        # build all packages
bun run dev          # start server + web app in dev mode
```

## Core Concept

Different AI models and harnesses excel at different tasks. Claude Code is better at frontend/UX, Codex is better at code review and backend architecture. Today, developers manually orchestrate these tools — copying output from one into another, assigning roles by hand.

Kumbaya automates this. A developer creates a **team** with a **lead agent** (PM or tech lead) and **specialist agents** (frontend, backend, designer, devops, QA). The lead agent decomposes requests into tasks, the **router** selects the best harness+model for each task, and agents communicate back-and-forth to plan, implement, review, and iterate.

## Architecture

```
apps/
  server/           Node.js backend — WebSocket server, harness adapters, orchestration
  web/              React frontend — team management UI, real-time agent viewer
  desktop/          Electron shell — wraps web app with native OS access

packages/
  contracts/        Core domain types (Agent, Team, Task, Channel, Harness, Router)
  orchestrator/     Team orchestration engine (routing, communication, task management)
```

## Domain Model

- **Harness**: An AI coding tool (Claude Code, Codex). Implements `HarnessAdapter`.
- **Model**: An AI model powering a harness (claude-opus-4-6, o3).
- **Role**: A functional specialization (product-manager, frontend, backend, etc.).
- **Agent**: An instance combining role + harness + model.
- **Team**: A group of agents with a designated lead.
- **Task**: A unit of work assignable to an agent. Has lifecycle, dependencies, and review states.
- **Channel**: Inter-agent communication pathway. Typed messages for task assignment, review, Q&A.
- **Router**: Selects the best harness+model for a given task based on capability profiles.

## Key Design Decisions

### Harness adapter pattern
Each harness (Claude Code, Codex) implements a common `HarnessAdapter` interface. Sessions are spawned as subprocesses. Communication is via CLI flags and JSON output. Adding a new harness = implementing one interface.

### Static routing with learned override
The `StaticRouter` uses hardcoded capability profiles (strength scores per task category). These encode observed real-world strengths: Claude Code scores 0.95 on frontend, Codex scores 0.95 on review. This is a starting point — future versions should learn routing from task outcomes.

### Inter-agent communication via ChannelBus
Agents communicate through typed messages on a pub/sub bus. Message types are explicit: `task_assignment`, `review_request`, `plan_proposal`, `question`, `answer`, etc. This replaces the manual copy-paste between tools.

### Lead agent decomposition
The lead agent receives the user's request and produces structured task definitions. The orchestrator parses these and manages the execution lifecycle. This mirrors the PM/tech-lead workflow from the manual example.

## Code Patterns

### Adding a new harness
```typescript
// 1. Add to HarnessKind union in contracts/src/harness.ts
export type HarnessKind = "claude-code" | "codex" | "new-harness";

// 2. Implement HarnessAdapter in apps/server/src/providers/
export class NewHarnessAdapter implements HarnessAdapter {
  readonly kind = "new-harness" as const;
  // ...
}

// 3. Register in apps/server/src/index.ts
harnesses.set("new-harness", new NewHarnessAdapter());

// 4. Add capability profile in contracts/src/router.ts
```

### Adding a new role
```typescript
// Add to BUILTIN_ROLES in contracts/src/role.ts
```

## Testing

```bash
bun run test                    # all packages
cd packages/orchestrator && bun test  # orchestrator only
```

## Development

- TypeScript strict mode everywhere
- Bun workspace monorepo with Turbo orchestration
- WebSocket protocol for client-server communication
- All domain types in `@kumbaya/contracts` — single source of truth
