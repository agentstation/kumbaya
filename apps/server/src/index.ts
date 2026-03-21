/**
 * Kumbaya server — orchestrates multi-agent teams.
 *
 * Starts a WebSocket server that the desktop/web client connects to.
 * Manages harness adapters, the router, and the team orchestrator.
 */

import { WebSocketServer, type WebSocket } from "ws";
import type { HarnessAdapter, HarnessKind } from "@kumbaya/contracts";
import {
  InMemoryChannelBus,
  StaticRouter,
  TaskManager,
  TeamOrchestrator,
} from "@kumbaya/orchestrator";

import { ClaudeCodeAdapter } from "./providers/claude-code.js";
import { CodexAdapter } from "./providers/codex.js";

const PORT = parseInt(process.env["KUMBAYA_PORT"] ?? "4200", 10);

// --- Initialize harness adapters ---
const harnesses = new Map<HarnessKind, HarnessAdapter>();
harnesses.set("claude-code", new ClaudeCodeAdapter());
harnesses.set("codex", new CodexAdapter());

// --- Initialize orchestration components ---
const router = new StaticRouter();
const taskManager = new TaskManager();
const channelBus = new InMemoryChannelBus();

// --- Track active orchestrators ---
const orchestrators = new Map<string, TeamOrchestrator>();

// --- WebSocket server ---
const wss = new WebSocketServer({ port: PORT });

console.log(`kumbaya server listening on ws://localhost:${PORT}`);

wss.on("connection", (ws: WebSocket) => {
  console.log("client connected");

  ws.on("message", async (data: Buffer) => {
    try {
      const msg = JSON.parse(data.toString()) as {
        type: string;
        payload: Record<string, unknown>;
      };

      switch (msg.type) {
        case "create_team": {
          const { name, cwd, lead, agents } = msg.payload as {
            name: string;
            cwd: string;
            lead: { role: string; harness: HarnessKind; model: string };
            agents?: readonly {
              role: string;
              harness?: HarnessKind;
              model?: string;
            }[];
          };

          const teamId = `team-${Date.now()}`;
          const leadAgent = {
            id: `${teamId}-lead`,
            name: `${lead.role} (lead)`,
            role: lead.role,
            harness: lead.harness,
            model: lead.model,
          };

          const subAgents = (agents ?? []).map((a, i) => ({
            id: `${teamId}-agent-${i}`,
            name: a.role,
            role: a.role,
            harness: a.harness ?? lead.harness,
            model: a.model ?? lead.model,
          }));

          const orchestrator = new TeamOrchestrator(
            {
              id: teamId,
              name,
              cwd,
              leadAgentId: leadAgent.id,
              agents: [leadAgent, ...subAgents],
            },
            { harnesses, router, taskManager, channelBus },
          );

          orchestrators.set(teamId, orchestrator);

          ws.send(
            JSON.stringify({
              type: "team_created",
              payload: { teamId, state: orchestrator.state },
            }),
          );
          break;
        }

        case "execute": {
          const { teamId, request } = msg.payload as {
            teamId: string;
            request: string;
          };

          const orchestrator = orchestrators.get(teamId);
          if (!orchestrator) {
            ws.send(
              JSON.stringify({
                type: "error",
                payload: { message: `Team not found: ${teamId}` },
              }),
            );
            break;
          }

          // Subscribe to channel messages for real-time updates
          const unsub = channelBus.subscribe("*", (channelMsg) => {
            ws.send(
              JSON.stringify({
                type: "channel_message",
                payload: channelMsg,
              }),
            );
          });

          try {
            const result = await orchestrator.execute(request);
            ws.send(
              JSON.stringify({
                type: "execution_complete",
                payload: { teamId, result },
              }),
            );
          } catch (error) {
            ws.send(
              JSON.stringify({
                type: "error",
                payload: {
                  message:
                    error instanceof Error
                      ? error.message
                      : String(error),
                },
              }),
            );
          } finally {
            unsub();
          }
          break;
        }

        case "get_state": {
          const { teamId } = msg.payload as { teamId: string };
          const orchestrator = orchestrators.get(teamId);
          ws.send(
            JSON.stringify({
              type: "team_state",
              payload: orchestrator?.state ?? null,
            }),
          );
          break;
        }

        default:
          ws.send(
            JSON.stringify({
              type: "error",
              payload: { message: `Unknown message type: ${msg.type}` },
            }),
          );
      }
    } catch (error) {
      ws.send(
        JSON.stringify({
          type: "error",
          payload: {
            message:
              error instanceof Error ? error.message : String(error),
          },
        }),
      );
    }
  });

  ws.on("close", () => {
    console.log("client disconnected");
  });
});

// Graceful shutdown
process.on("SIGINT", async () => {
  console.log("shutting down...");
  for (const orchestrator of orchestrators.values()) {
    await orchestrator.shutdown();
  }
  wss.close();
  process.exit(0);
});
