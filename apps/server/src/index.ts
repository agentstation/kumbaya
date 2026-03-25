/**
 * Kumbaya server — orchestrates multi-agent teams.
 *
 * Starts a WebSocket server that the desktop/web client connects to.
 * Manages harness adapters, the router, and the team orchestrator.
 * Detects installed harnesses and provides install/update management.
 */

import { spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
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
import { checkForUpdate, detectAllHarnesses, getCurrentPlatform, type HarnessStatus } from "./harness-registry.js";

const PORT = parseInt(process.env["KUMBAYA_PORT"] ?? "4200", 10);

const HARNESS_MODELS: Record<string, string[]> = {
  "claude-code": [
    "claude-sonnet-4-6",
    "claude-opus-4-6",
    "claude-opus-4-5-20251101",
    "claude-haiku-4-5-20251001",
    "sonnet",     // alias → latest sonnet
    "opus",       // alias → latest opus
    "haiku",      // alias → latest haiku
  ],
  "codex": [
    "gpt-5.4",
    "gpt-5.4-mini",
    "gpt-5.3-codex",
    "gpt-5.3-codex-spark",
    "gpt-5.2-codex",
    "gpt-5.2",
  ],
};

// --- Detect harnesses and register available ones ---
let harnessStatuses = detectAllHarnesses();

const harnesses = new Map<HarnessKind, HarnessAdapter>();

function registerAvailableHarnesses() {
  harnesses.clear();
  for (const h of harnessStatuses) {
    if (h.available) {
      switch (h.kind) {
        case "claude-code":
          harnesses.set("claude-code", new ClaudeCodeAdapter());
          break;
        case "codex":
          harnesses.set("codex", new CodexAdapter());
          break;
      }
      console.log(`  ✓ ${h.kind} v${h.version} — available`);
    } else {
      console.log(`  ✗ ${h.kind} — not installed`);
    }
  }
}

registerAvailableHarnesses();

if (harnesses.size === 0) {
  console.warn("\nNo harness CLIs found. You can install them from the UI.\n");
}

// --- Initialize orchestration components ---
const router = new StaticRouter();

// --- Track active orchestrators ---
const orchestrators = new Map<string, { orchestrator: TeamOrchestrator; channelBus: InMemoryChannelBus }>();

// --- WebSocket server ---
const wss = new WebSocketServer({ port: PORT });

console.log(`\nkumbaya server listening on ws://localhost:${PORT}`);
console.log(`platform: ${getCurrentPlatform()}`);
console.log(`available harnesses: ${[...harnesses.keys()].join(", ") || "none"}\n`);

/** Run a shell command and stream output back over WebSocket */
function runCommandWithOutput(
  ws: WebSocket,
  cmd: string,
  args: string[],
  requestId: string,
): Promise<{ exitCode: number; output: string }> {
  return new Promise((resolve) => {
    const proc = spawn(cmd, args, {
      shell: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, FORCE_COLOR: "0" },
    });

    let output = "";

    proc.stdout?.on("data", (data: Buffer) => {
      const text = data.toString();
      output += text;
      ws.send(JSON.stringify({
        type: "command_output",
        payload: { requestId, stream: "stdout", text },
      }));
    });

    proc.stderr?.on("data", (data: Buffer) => {
      const text = data.toString();
      output += text;
      ws.send(JSON.stringify({
        type: "command_output",
        payload: { requestId, stream: "stderr", text },
      }));
    });

    proc.on("close", (code) => {
      resolve({ exitCode: code ?? 1, output });
    });

    proc.on("error", (err) => {
      resolve({ exitCode: 1, output: err.message });
    });
  });
}

wss.on("connection", (ws: WebSocket) => {
  console.log("client connected");

  // Send welcome with harness status and platform info
  ws.send(
    JSON.stringify({
      type: "welcome",
      payload: {
        platform: getCurrentPlatform(),
        harnesses: harnessStatuses,
        cwd: process.cwd(),
        models: HARNESS_MODELS,
      },
    }),
  );

  ws.on("message", async (data: Buffer) => {
    try {
      const msg = JSON.parse(data.toString()) as {
        type: string;
        payload: Record<string, unknown>;
      };

      switch (msg.type) {
        case "refresh_harnesses": {
          harnessStatuses = detectAllHarnesses();
          registerAvailableHarnesses();
          ws.send(
            JSON.stringify({
              type: "harnesses_updated",
              payload: { harnesses: harnessStatuses },
            }),
          );
          break;
        }

        case "validate_path": {
          const { path: rawPath } = msg.payload as { path: string };
          // Expand ~ and resolve
          const expanded = rawPath.startsWith("~")
            ? resolve(homedir(), rawPath.slice(rawPath.startsWith("~/") ? 2 : 1))
            : resolve(rawPath);
          let valid = false;
          let error: string | null = null;
          try {
            if (!existsSync(expanded)) {
              error = "Path does not exist";
            } else if (!statSync(expanded).isDirectory()) {
              error = "Path is not a directory";
            } else {
              valid = true;
            }
          } catch {
            error = "Cannot access path";
          }
          ws.send(JSON.stringify({
            type: "path_validated",
            payload: { path: rawPath, resolved: expanded, valid, error },
          }));
          break;
        }

        case "check_updates": {
          const { kind } = msg.payload as { kind: string };
          const harness = harnessStatuses.find((h) => h.kind === kind);

          if (!harness || !harness.available || !harness.version) {
            ws.send(JSON.stringify({
              type: "error",
              payload: { message: `Cannot check updates for ${kind}: not installed` },
            }));
            break;
          }

          const updateInfo = await checkForUpdate(kind, harness.version);
          harness.latestVersion = updateInfo.latestVersion;
          harness.updateAvailable = updateInfo.updateAvailable;
          harness.lastChecked = Date.now();

          ws.send(JSON.stringify({
            type: "harnesses_updated",
            payload: { harnesses: harnessStatuses },
          }));
          break;
        }

        case "install_harness": {
          const { kind, method } = msg.payload as { kind: string; method?: string };
          const requestId = `install-${kind}-${Date.now()}`;

          const status = harnessStatuses.find((h) => h.kind === kind);
          if (!status) {
            ws.send(JSON.stringify({
              type: "error",
              payload: { message: `Unknown harness kind: ${kind}` },
            }));
            break;
          }

          const installPlatform = getCurrentPlatform();
          const info = status.install[installPlatform];
          if (!info) {
            ws.send(JSON.stringify({
              type: "error",
              payload: { message: `No install info for platform: ${installPlatform}` },
            }));
            break;
          }

          let cmd: string;
          if (method && method !== "default") {
            const alt = info.alternatives.find((a) => a.label.toLowerCase() === method.toLowerCase());
            if (!alt) {
              ws.send(JSON.stringify({
                type: "error",
                payload: { message: `Unknown install method: ${method}` },
              }));
              break;
            }
            cmd = alt.cmd;
          } else {
            cmd = info.installCmd;
          }

          ws.send(JSON.stringify({
            type: "command_start",
            payload: { requestId, kind, cmd },
          }));

          const result = await runCommandWithOutput(ws, cmd, [], requestId);

          // Re-detect harnesses after install
          harnessStatuses = detectAllHarnesses();
          registerAvailableHarnesses();

          ws.send(JSON.stringify({
            type: "command_complete",
            payload: {
              requestId,
              kind,
              exitCode: result.exitCode,
              success: result.exitCode === 0,
              harnesses: harnessStatuses,
            },
          }));
          break;
        }

        case "update_harness": {
          const { kind } = msg.payload as { kind: string };
          const requestId = `update-${kind}-${Date.now()}`;

          const updateStatus = harnessStatuses.find((h) => h.kind === kind);
          if (!updateStatus?.updateCmd) {
            ws.send(JSON.stringify({
              type: "error",
              payload: { message: `No update command available for ${kind}` },
            }));
            break;
          }
          const cmd = updateStatus.updateCmd;

          ws.send(JSON.stringify({
            type: "command_start",
            payload: { requestId, kind, cmd },
          }));

          const result = await runCommandWithOutput(ws, cmd, [], requestId);

          // Re-detect after update
          harnessStatuses = detectAllHarnesses();
          registerAvailableHarnesses();

          ws.send(JSON.stringify({
            type: "command_complete",
            payload: {
              requestId,
              kind,
              exitCode: result.exitCode,
              success: result.exitCode === 0,
              harnesses: harnessStatuses,
            },
          }));
          break;
        }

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

          if (!harnesses.has(lead.harness)) {
            ws.send(
              JSON.stringify({
                type: "error",
                payload: {
                  message: `Harness "${lead.harness}" is not available. Installed: ${[...harnesses.keys()].join(", ") || "none"}`,
                },
              }),
            );
            break;
          }

          const teamId = `team-${Date.now()}`;
          const leadAgent = {
            id: `${teamId}-lead`,
            name: `${lead.role} (lead)`,
            role: lead.role,
            harness: lead.harness,
            model: lead.model,
          };

          const defaultHarness = lead.harness;
          const subAgents = (agents ?? []).map((a, i) => {
            const agentHarness = a.harness && harnesses.has(a.harness)
              ? a.harness
              : defaultHarness;
            return {
              id: `${teamId}-agent-${i}`,
              name: a.role,
              role: a.role,
              harness: agentHarness,
              model: a.model ?? lead.model,
            };
          });

          const teamTaskManager = new TaskManager();
          const teamChannelBus = new InMemoryChannelBus();
          const orchestrator = new TeamOrchestrator(
            {
              id: teamId,
              name,
              cwd,
              leadAgentId: leadAgent.id,
              agents: [leadAgent, ...subAgents],
            },
            { harnesses, router, taskManager: teamTaskManager, channelBus: teamChannelBus },
          );

          orchestrators.set(teamId, { orchestrator, channelBus: teamChannelBus });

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

          const teamEntry = orchestrators.get(teamId);
          if (!teamEntry) {
            ws.send(
              JSON.stringify({
                type: "error",
                payload: { message: `Team not found: ${teamId}` },
              }),
            );
            break;
          }

          const unsub = teamEntry.channelBus.subscribe("*", (channelMsg) => {
            ws.send(
              JSON.stringify({
                type: "channel_message",
                payload: channelMsg,
              }),
            );
          });

          try {
            const result = await teamEntry.orchestrator.execute(request);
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
          const stateEntry = orchestrators.get(teamId);
          ws.send(
            JSON.stringify({
              type: "team_state",
              payload: stateEntry?.orchestrator.state ?? null,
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
  console.log("\nshutting down...");
  for (const entry of orchestrators.values()) {
    await entry.orchestrator.shutdown();
  }
  wss.close();
  process.exit(0);
});
