import { useState, useRef, useCallback, useEffect } from "react";

type Message = {
  type: string;
  payload: Record<string, unknown>;
};

type ChannelMsg = {
  id: string;
  fromAgent: string;
  toAgent: string;
  type: string;
  content: string;
  timestamp: number;
};

type HarnessInstallInfo = {
  installCmd: string;
  alternatives: { label: string; cmd: string }[];
  prerequisites: string[];
  docsUrl: string;
};

type HarnessStatus = {
  kind: string;
  available: boolean;
  version: string | null;
  updateAvailable: boolean | null;
  latestVersion: string | null;
  lastChecked: number | null;
  updateCmd: string | null;
  install: Record<string, HarnessInstallInfo>;
};

type Session = {
  id: string;
  projectId: string;
  teamId: string | null;
  name: string;
  status: "idle" | "planning" | "working" | "reviewing" | "completed" | "error";
  messages: ChannelMsg[];
  result: string | null;
  createdAt: number;
  leadRole: string;
  leadHarness: string;
  leadModel: string;
  request: string;
  log: string[];
};

type Project = {
  id: string;
  name: string;
  path: string;
  expanded: boolean;
  sessions: Session[];
};

type MainView = { kind: "welcome" } | { kind: "settings" } | { kind: "session"; sessionId: string; projectId: string };

const WS_URL = "ws://localhost:4200";

let nextId = 1;
function genId(prefix: string): string {
  return `${prefix}-${Date.now()}-${nextId++}`;
}

function formatModelName(model: string): string {
  const names: Record<string, string> = {
    "claude-sonnet-4-6": "Sonnet 4.6",
    "claude-opus-4-6": "Opus 4.6",
    "claude-opus-4-5-20251101": "Opus 4.5",
    "claude-haiku-4-5-20251001": "Haiku 4.5",
    "sonnet": "Sonnet (latest)",
    "opus": "Opus (latest)",
    "haiku": "Haiku (latest)",
    "gpt-5.4": "GPT-5.4",
    "gpt-5.4-mini": "GPT-5.4 Mini",
    "gpt-5.3-codex": "GPT-5.3 Codex",
    "gpt-5.3-codex-spark": "GPT-5.3 Codex Spark",
    "gpt-5.2-codex": "GPT-5.2 Codex",
    "gpt-5.2": "GPT-5.2",
  };
  return names[model] ?? model;
}

const STATUS_PRIORITY: Record<Session["status"], number> = {
  error: 5,
  working: 4,
  planning: 3,
  reviewing: 2,
  completed: 1,
  idle: 0,
};

function getProjectStatus(sessions: Session[]): Session["status"] | null {
  if (sessions.length === 0) return null;
  let highest: Session["status"] = "idle";
  for (const s of sessions) {
    if (STATUS_PRIORITY[s.status] > STATUS_PRIORITY[highest]) {
      highest = s.status;
    }
  }
  return highest === "idle" ? null : highest;
}

function relativeTime(ts: number): string {
  const diff = Math.floor((Date.now() - ts) / 1000);
  if (diff < 10) return "just now";
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

function basename(p: string): string {
  const parts = p.replace(/\/+$/, "").split("/");
  return parts[parts.length - 1] || p;
}

const statusColors: Record<Session["status"], string> = {
  idle: "#666",
  planning: "#3b82f6",
  working: "#14b8a6",
  reviewing: "#f59e0b",
  completed: "#4ade80",
  error: "#ef4444",
};

const statusPulse: Record<Session["status"], boolean> = {
  idle: false,
  planning: true,
  working: true,
  reviewing: false,
  completed: false,
  error: false,
};

export function App() {
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectAttemptRef = useRef(0);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [connected, setConnected] = useState(false);
  const [serverPlatform, setServerPlatform] = useState("macos");
  const [harnessStatuses, setHarnessStatuses] = useState<HarnessStatus[]>([]);
  const [harnessModels, setHarnessModels] = useState<Record<string, string[]>>({});
  const [cmdOutput, setCmdOutput] = useState<Record<string, string>>({});
  const [cmdRunning, setCmdRunning] = useState<Record<string, boolean>>({});
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  // Sidebar state — initialize from localStorage
  const [projects, setProjects] = useState<Project[]>(() => {
    try {
      const saved = localStorage.getItem("kumbaya-projects");
      return saved ? JSON.parse(saved) : [];
    } catch { return []; }
  });
  const [mainView, setMainView] = useState<MainView>(() => {
    try {
      const saved = localStorage.getItem("kumbaya-view");
      return saved ? JSON.parse(saved) : { kind: "welcome" };
    } catch { return { kind: "welcome" }; }
  });
  const [previousView, setPreviousView] = useState<MainView>({ kind: "welcome" });
  const [addingProject, setAddingProject] = useState(false);
  const [newProjectPath, setNewProjectPath] = useState("");
  const [serverCwd, setServerCwd] = useState<string | null>(null);
  const [pathError, setPathError] = useState<string | null>(null);
  const isDesktop = !!(window as unknown as { kumbayaBridge?: { isDesktop: boolean } }).kumbayaBridge?.isDesktop;

  // Executing session tracking
  const [executingSessionId, setExecutingSessionId] = useState<string | null>(null);

  // Context menu state
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; type: "project" | "session"; id: string; projectId: string } | null>(null);

  // Inline rename state
  const [renamingSessionId, setRenamingSessionId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");

  const addLogToSession = useCallback((sessionId: string, msg: string) => {
    setProjects((prev) =>
      prev.map((p) => ({
        ...p,
        sessions: p.sessions.map((s) =>
          s.id === sessionId
            ? { ...s, log: [...s.log, `[${new Date().toLocaleTimeString()}] ${msg}`] }
            : s,
        ),
      })),
    );
  }, []);

  const updateSession = useCallback((sessionId: string, updater: (s: Session) => Session) => {
    setProjects((prev) =>
      prev.map((p) => ({
        ...p,
        sessions: p.sessions.map((s) => (s.id === sessionId ? updater(s) : s)),
      })),
    );
  }, []);

  const findSession = useCallback(
    (sessionId: string): Session | undefined => {
      for (const p of projects) {
        const s = p.sessions.find((s) => s.id === sessionId);
        if (s) return s;
      }
      return undefined;
    },
    [projects],
  );

  // Auto-scroll messages
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [projects, mainView]);

  // Persist projects to localStorage with 500ms debounce
  useEffect(() => {
    const timer = setTimeout(() => {
      localStorage.setItem("kumbaya-projects", JSON.stringify(projects));
    }, 500);
    return () => clearTimeout(timer);
  }, [projects]);

  // Persist mainView to localStorage
  useEffect(() => {
    localStorage.setItem("kumbaya-view", JSON.stringify(mainView));
  }, [mainView]);

  // Flush state on beforeunload
  useEffect(() => {
    const handler = () => {
      localStorage.setItem("kumbaya-projects", JSON.stringify(projects));
      localStorage.setItem("kumbaya-view", JSON.stringify(mainView));
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [projects, mainView]);

  const connect = useCallback(() => {
    const ws = new WebSocket(WS_URL);
    wsRef.current = ws;

    ws.onopen = () => {
      setConnected(true);
      reconnectAttemptRef.current = 0;
    };

    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data as string) as Message;

      switch (msg.type) {
        case "welcome": {
          const p = msg.payload["platform"] as string;
          const h = msg.payload["harnesses"] as HarnessStatus[];
          const cwd = msg.payload["cwd"] as string | undefined;
          const models = msg.payload["models"] as Record<string, string[]> | undefined;
          setServerPlatform(p);
          setHarnessStatuses(h);
          if (models) setHarnessModels(models);
          if (cwd) setServerCwd(cwd);
          // Auto-bootstrap project from server CWD (like t3code's autoBootstrapProjectFromCwd)
          if (cwd) {
            setProjects((currentProjects) => {
              if (currentProjects.length === 0) {
                const proj: Project = {
                  id: genId("proj"),
                  name: basename(cwd),
                  path: cwd,
                  expanded: true,
                  sessions: [],
                };
                // Can't call addSession here directly since project isn't in state yet
                // so we build the project with a session inline
                const firstAvailable = h.find((x) => x.available);
                const session: Session = {
                  id: genId("sess"),
                  projectId: proj.id,
                  teamId: null,
                  name: "New session",
                  status: "idle",
                  messages: [],
                  result: null,
                  createdAt: Date.now(),
                  leadRole: "tech-lead",
                  leadHarness: firstAvailable?.kind ?? "",
                  leadModel: "claude-sonnet-4-6",
                  request: "",
                  log: [],
                };
                proj.sessions = [session];
                setMainView({ kind: "session", sessionId: session.id, projectId: proj.id });
                return [proj];
              }
              return currentProjects;
            });
          }
          break;
        }
        case "path_validated": {
          const { resolved, valid, error: pathErr } = msg.payload as { resolved: string; valid: boolean; error: string | null };
          if (!valid) {
            setPathError(pathErr ?? "Invalid path");
          } else {
            setPathError(null);
            const proj: Project = {
              id: genId("proj"),
              name: basename(resolved),
              path: resolved,
              expanded: true,
              sessions: [],
            };
            setNewProjectPath("");
            setAddingProject(false);
            addSession(proj.id, proj);
          }
          break;
        }
        case "harnesses_updated": {
          const h = msg.payload["harnesses"] as HarnessStatus[];
          setHarnessStatuses(h);
          break;
        }
        case "command_start": {
          const { requestId } = msg.payload as { requestId: string };
          setCmdRunning((prev) => ({ ...prev, [requestId]: true }));
          setCmdOutput((prev) => ({ ...prev, [requestId]: "" }));
          break;
        }
        case "command_output": {
          const { requestId, text } = msg.payload as { requestId: string; text: string };
          setCmdOutput((prev) => ({ ...prev, [requestId]: (prev[requestId] ?? "") + text }));
          break;
        }
        case "command_complete": {
          const { requestId, success, harnesses: h } = msg.payload as {
            requestId: string;
            success: boolean;
            harnesses: HarnessStatus[];
          };
          setCmdRunning((prev) => ({ ...prev, [requestId]: false }));
          if (h) setHarnessStatuses(h);
          void success;
          break;
        }
        case "team_created": {
          const id = msg.payload["teamId"] as string;
          setExecutingSessionId((currentExecId) => {
            if (currentExecId) {
              setProjects((prev) =>
                prev.map((p) => ({
                  ...p,
                  sessions: p.sessions.map((s) =>
                    s.id === currentExecId
                      ? {
                          ...s,
                          teamId: id,
                          log: [...s.log, `[${new Date().toLocaleTimeString()}] Team created: ${id}`],
                        }
                      : s,
                  ),
                })),
              );
            }
            return currentExecId;
          });
          break;
        }
        case "channel_message": {
          const cm = msg.payload as unknown as ChannelMsg;
          setExecutingSessionId((currentExecId) => {
            if (currentExecId) {
              setProjects((prev) =>
                prev.map((p) => ({
                  ...p,
                  sessions: p.sessions.map((s) =>
                    s.id === currentExecId ? { ...s, messages: [...s.messages, cm], status: "working" } : s,
                  ),
                })),
              );
            }
            return currentExecId;
          });
          break;
        }
        case "execution_complete": {
          const r = msg.payload["result"] as string;
          setExecutingSessionId((currentExecId) => {
            if (currentExecId) {
              setProjects((prev) =>
                prev.map((p) => ({
                  ...p,
                  sessions: p.sessions.map((s) =>
                    s.id === currentExecId
                      ? {
                          ...s,
                          result: r,
                          status: "completed" as const,
                          log: [...s.log, `[${new Date().toLocaleTimeString()}] Execution complete`],
                        }
                      : s,
                  ),
                })),
              );
            }
            return null;
          });
          break;
        }
        case "error": {
          const errMsg = msg.payload["message"] as string;
          setExecutingSessionId((currentExecId) => {
            if (currentExecId) {
              setProjects((prev) =>
                prev.map((p) => ({
                  ...p,
                  sessions: p.sessions.map((s) =>
                    s.id === currentExecId
                      ? {
                          ...s,
                          status: "error" as const,
                          log: [...s.log, `[${new Date().toLocaleTimeString()}] ERROR: ${errMsg}`],
                        }
                      : s,
                  ),
                })),
              );
            }
            return null;
          });
          break;
        }
      }
    };

    ws.onclose = () => {
      setConnected(false);
      const attempt = reconnectAttemptRef.current++;
      const delay = Math.min(1000 * Math.pow(2, attempt), 15000);
      reconnectTimerRef.current = setTimeout(() => connect(), delay);
    };

    ws.onerror = () => {
      void 0;
    };
  }, []);

  useEffect(() => {
    connect();
    return () => {
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      wsRef.current?.close();
    };
  }, [connect]);

  const send = (type: string, payload: Record<string, unknown>) => {
    wsRef.current?.send(JSON.stringify({ type, payload }));
  };

  const addProject = () => {
    const trimmed = newProjectPath.trim();
    if (!trimmed) return;
    setPathError(null);
    // Validate path via server — result handled in message handler
    send("validate_path", { path: trimmed });
  };

  const toggleProject = (projectId: string) => {
    setProjects((prev) => prev.map((p) => (p.id === projectId ? { ...p, expanded: !p.expanded } : p)));
  };

  const addSession = (projectId: string, newProject?: Project) => {
    const firstAvailable = harnessStatuses.find((h) => h.available);
    const session: Session = {
      id: genId("sess"),
      projectId,
      teamId: null,
      name: "New session",
      status: "idle",
      messages: [],
      result: null,
      createdAt: Date.now(),
      leadRole: "tech-lead",
      leadHarness: firstAvailable?.kind ?? "",
      leadModel: "claude-sonnet-4-6",
      request: "",
      log: [],
    };
    if (newProject) {
      // Project not in state yet — add it with the session
      setProjects((prev) => [...prev, { ...newProject, expanded: true, sessions: [session] }]);
    } else {
      setProjects((prev) =>
        prev.map((p) => (p.id === projectId ? { ...p, expanded: true, sessions: [...p.sessions, session] } : p)),
      );
    }
    setMainView({ kind: "session", sessionId: session.id, projectId });
  };

  const selectSession = (sessionId: string, projectId: string) => {
    setMainView({ kind: "session", sessionId, projectId });
  };

  const removeProject = (projectId: string) => {
    setProjects(prev => prev.filter(p => p.id !== projectId));
    if (mainView.kind === "session" && mainView.projectId === projectId) {
      setMainView({ kind: "welcome" });
    }
  };

  const removeSession = (sessionId: string, projectId: string) => {
    setProjects(prev => prev.map(p =>
      p.id === projectId
        ? { ...p, sessions: p.sessions.filter(s => s.id !== sessionId) }
        : p
    ));
    if (mainView.kind === "session" && mainView.sessionId === sessionId) {
      setMainView({ kind: "welcome" });
    }
  };

  const startRenameSession = (sessionId: string) => {
    const session = findSession(sessionId);
    if (session) {
      setRenamingSessionId(sessionId);
      setRenameValue(session.name);
    }
  };

  const commitRename = () => {
    if (renamingSessionId && renameValue.trim()) {
      updateSession(renamingSessionId, (s) => ({ ...s, name: renameValue.trim() }));
    }
    setRenamingSessionId(null);
    setRenameValue("");
  };

  const cancelRename = () => {
    setRenamingSessionId(null);
    setRenameValue("");
  };

  const createTeamAndExecute = (session: Session, project: Project) => {
    if (!session.leadHarness || !session.request.trim()) return;

    // Update session name from request
    const sessionName = session.request.trim().slice(0, 40) || "New session";
    updateSession(session.id, (s) => ({ ...s, name: sessionName, status: "planning" }));
    setExecutingSessionId(session.id);

    send("create_team", {
      name: `team-${session.id}`,
      cwd: project.path || "/tmp",
      lead: { role: session.leadRole, harness: session.leadHarness, model: session.leadModel },
      agents: [
        { role: "frontend", harness: session.leadHarness, model: session.leadModel },
        { role: "backend", harness: session.leadHarness, model: session.leadModel },
      ],
    });

    // Wait for team_created, then execute
    const checkTeam = setInterval(() => {
      setProjects((prev) => {
        for (const p of prev) {
          const s = p.sessions.find((s) => s.id === session.id);
          if (s?.teamId) {
            clearInterval(checkTeam);
            send("execute", { teamId: s.teamId, request: session.request });
          }
        }
        return prev;
      });
    }, 200);

    // Timeout after 30s
    setTimeout(() => clearInterval(checkTeam), 30000);
  };

  const executeSession = (session: Session) => {
    if (!session.teamId || !session.request.trim()) return;
    updateSession(session.id, (s) => ({ ...s, status: "planning", messages: [], result: null }));
    setExecutingSessionId(session.id);
    send("execute", { teamId: session.teamId, request: session.request });
  };

  // Find current session data
  const currentSession =
    mainView.kind === "session" ? findSession(mainView.sessionId) : undefined;
  const currentProject =
    mainView.kind === "session" ? projects.find((p) => p.id === mainView.projectId) : undefined;
  const isExecuting = currentSession ? executingSessionId === currentSession.id : false;
  const anyAvailable = harnessStatuses.some((h) => h.available);

  // suppress unused warning
  void addLogToSession;

  return (
    <div className="flex h-full overflow-hidden">
      {/* Sidebar */}
      <div className="w-64 min-w-64 border-r border-border bg-card text-foreground flex flex-col overflow-hidden">
        {/* SidebarHeader — extra top padding for macOS traffic lights */}
        <div className={`flex flex-col gap-2 p-2 ${isDesktop ? "pt-10 drag-region" : ""}`}>
          <div className="flex items-center justify-between px-2">
            <span className="text-base font-bold tracking-tight">kumbaya</span>
            <button
              onClick={() => setAddingProject(true)}
              className="flex aspect-square w-5 items-center justify-center rounded-lg p-0 text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground cursor-pointer border-none bg-transparent [&>svg]:size-4 [&>svg]:shrink-0"
              title="Add project"
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M8 3V13M3 8H13" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/></svg>
            </button>
          </div>
        </div>

        {/* Add project inline form */}
        {addingProject && (
          <div className="flex flex-col gap-2 p-2 border-b border-border bg-muted">
            <div className="text-xs text-muted-foreground px-2">Project folder:</div>
            {/* Browse button (desktop only) */}
            {isDesktop && (
              <button
                onClick={async () => {
                  const bridge = (window as unknown as { kumbayaBridge: { pickFolder: () => Promise<string | null> } }).kumbayaBridge;
                  const folder = await bridge.pickFolder();
                  if (folder) {
                    setNewProjectPath(folder);
                    setPathError(null);
                  }
                }}
                className="flex items-center justify-center gap-2 w-full bg-secondary text-secondary-foreground border-none rounded-lg px-2.5 py-1.5 text-sm cursor-pointer hover:bg-sidebar-accent"
              >
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M2 4C2 3.44772 2.44772 3 3 3H6.5L8 5H13C13.5523 5 14 5.44772 14 6V12C14 12.5523 13.5523 13 13 13H3C2.44772 13 2 12.5523 2 12V4Z" stroke="currentColor" strokeWidth="1.2"/></svg>
                Browse for folder
              </button>
            )}
            {/* Path input */}
            <div className="flex gap-1.5">
              <input
                value={newProjectPath}
                onChange={(e) => { setNewProjectPath(e.target.value); setPathError(null); }}
                placeholder={serverCwd ?? "/path/to/project"}
                className={`flex-1 min-w-0 bg-background border rounded-lg px-2.5 py-1.5 text-foreground text-sm font-mono outline-none ${pathError ? "border-destructive" : "border-border"}`}
                autoFocus
                onKeyDown={(e) => {
                  if (e.key === "Enter") addProject();
                  if (e.key === "Escape") {
                    setAddingProject(false);
                    setNewProjectPath("");
                    setPathError(null);
                  }
                }}
              />
              <button
                onClick={addProject}
                disabled={!newProjectPath.trim()}
                className="shrink-0 bg-primary text-primary-foreground border-none rounded-lg px-2.5 py-1.5 text-xs font-medium cursor-pointer whitespace-nowrap disabled:opacity-60"
              >
                Add
              </button>
            </div>
            {/* Path error */}
            {pathError && (
              <div className="text-[11px] text-destructive leading-tight px-0.5">{pathError}</div>
            )}
            {/* Cancel */}
            <button
              onClick={() => {
                setAddingProject(false);
                setNewProjectPath("");
                setPathError(null);
              }}
              className="text-[11px] text-muted-foreground/50 hover:text-muted-foreground bg-transparent border-none cursor-pointer text-left px-0.5"
            >
              Cancel
            </button>
          </div>
        )}

        {/* SidebarContent (scrollable area) */}
        <div className="flex w-full min-w-0 flex-col gap-2 flex-1 overflow-y-auto">
          {/* SidebarGroup */}
          <div className="relative flex w-full min-w-0 flex-col p-2">
            {/* SidebarGroupLabel */}
            <div className="flex h-8 shrink-0 items-center px-2 text-xs font-medium text-muted-foreground">
              Projects
            </div>

            {/* SidebarMenu */}
            <div className="flex w-full min-w-0 flex-col gap-1">
              {projects.length === 0 && !addingProject && (
                <div className="px-2 py-4 text-muted-foreground text-sm text-center">
                  No projects yet
                </div>
              )}

              {projects.map((proj) => (
                <div key={proj.id}>
                  {/* SidebarMenuItem */}
                  <div className="group/menu-item relative">
                    {/* SidebarMenuButton (project row) */}
                    <button
                      onClick={() => toggleProject(proj.id)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        const x = Math.min(e.clientX, window.innerWidth - 180);
                        const y = Math.min(e.clientY, window.innerHeight - 100);
                        setContextMenu({ x, y, type: "project", id: proj.id, projectId: proj.id });
                      }}
                      className="flex w-full cursor-pointer items-center gap-2 overflow-hidden rounded-lg p-2 text-left text-sm hover:bg-sidebar-accent hover:text-sidebar-accent-foreground bg-transparent border-none text-foreground [&>svg]:size-4 [&>svg]:shrink-0"
                    >
                      <span
                        className="text-muted-foreground transition-transform duration-150 [&>svg]:size-4 [&>svg]:shrink-0"
                        style={{
                          transform: proj.expanded ? "rotate(90deg)" : "rotate(0deg)",
                        }}
                      >
                        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M6 4L10 8L6 12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/></svg>
                      </span>
                      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" className="text-muted-foreground"><path d="M2 4C2 3.44772 2.44772 3 3 3H6.5L8 5H13C13.5523 5 14 5.44772 14 6V12C14 12.5523 13.5523 13 13 13H3C2.44772 13 2 12.5523 2 12V4Z" stroke="currentColor" strokeWidth="1.2"/></svg>
                      <span
                        className="flex-1 overflow-hidden text-ellipsis whitespace-nowrap"
                        title={proj.path}
                      >
                        {proj.name}
                      </span>
                      {!proj.expanded && (() => {
                        const projStatus = getProjectStatus(proj.sessions);
                        if (!projStatus) return null;
                        return (
                          <span
                            className="w-2 h-2 rounded-full shrink-0 ml-auto"
                            style={{
                              background: statusColors[projStatus],
                              animation: statusPulse[projStatus] ? "pulse 2s infinite" : "none",
                            }}
                          />
                        );
                      })()}
                    </button>
                    {/* SidebarMenuAction (+ button) */}
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        addSession(proj.id);
                      }}
                      className="absolute top-1.5 right-1 flex aspect-square w-5 items-center justify-center rounded-lg p-0 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground opacity-0 group-hover/menu-item:opacity-100 transition-opacity duration-150 bg-transparent border-none text-muted-foreground cursor-pointer [&>svg]:size-4 [&>svg]:shrink-0"
                      title="New session"
                    >
                      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M8 3V13M3 8H13" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/></svg>
                    </button>
                  </div>

                  {/* SidebarMenuSub (session container) */}
                  {proj.expanded && proj.sessions.length > 0 && (
                    <div className="mx-3.5 flex min-w-0 translate-x-px flex-col gap-1 border-l border-sidebar-border px-2.5 py-0.5">
                      {proj.sessions.map((sess) => {
                        const isSelected =
                          mainView.kind === "session" && mainView.sessionId === sess.id;
                        const isRenaming = renamingSessionId === sess.id;
                        return (
                          <button
                            key={sess.id}
                            onClick={() => selectSession(sess.id, proj.id)}
                            onContextMenu={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              const x = Math.min(e.clientX, window.innerWidth - 180);
                              const y = Math.min(e.clientY, window.innerHeight - 100);
                              setContextMenu({ x, y, type: "session", id: sess.id, projectId: proj.id });
                            }}
                            data-active={isSelected}
                            className="flex h-7 min-w-0 cursor-pointer items-center gap-2 overflow-hidden rounded-lg px-2 text-sm hover:bg-sidebar-accent hover:text-sidebar-accent-foreground data-[active=true]:bg-sidebar-accent data-[active=true]:font-medium bg-transparent border-none text-foreground text-left"
                          >
                            <span
                              className="w-1.5 h-1.5 rounded-full shrink-0"
                              style={{
                                background: statusColors[sess.status],
                                animation: statusPulse[sess.status] ? "pulse 2s infinite" : "none",
                              }}
                            />
                            {isRenaming ? (
                              <input
                                value={renameValue}
                                onChange={(e) => setRenameValue(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") { e.preventDefault(); commitRename(); }
                                  if (e.key === "Escape") { e.preventDefault(); cancelRename(); }
                                  e.stopPropagation();
                                }}
                                onBlur={() => commitRename()}
                                onClick={(e) => e.stopPropagation()}
                                autoFocus
                                onFocus={(e) => e.target.select()}
                                className="bg-transparent outline-none border-none rounded px-0.5 text-sm w-full focus:ring-1 focus:ring-ring"
                              />
                            ) : (
                              <span
                                className="flex-1 overflow-hidden text-ellipsis whitespace-nowrap"
                                onDoubleClick={(e) => {
                                  e.stopPropagation();
                                  startRenameSession(sess.id);
                                }}
                              >
                                {sess.name}
                              </span>
                            )}
                            {!isRenaming && (
                              <span className="text-xs text-muted-foreground shrink-0">
                                {relativeTime(sess.createdAt)}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* SidebarFooter */}
        <div className="flex flex-col gap-2 p-2">
          <div className="flex items-center justify-between px-2">
            <button
              onClick={() => {
                if (mainView.kind === "settings") {
                  // Toggle back to previous view
                  setMainView(previousView);
                } else {
                  setPreviousView(mainView);
                  setMainView({ kind: "settings" });
                }
              }}
              className={`flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1 text-sm border-none [&>svg]:size-4 [&>svg]:shrink-0 ${
                mainView.kind === "settings"
                  ? "bg-sidebar-accent text-sidebar-accent-foreground font-medium"
                  : "bg-transparent text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
              }`}
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M8 10C9.10457 10 10 9.10457 10 8C10 6.89543 9.10457 6 8 6C6.89543 6 6 6.89543 6 8C6 9.10457 6.89543 10 8 10Z" stroke="currentColor" strokeWidth="1.2"/><path d="M13.5 8C13.5 7.66 13.47 7.32 13.42 7L14.92 5.87L13.92 4.14L12.17 4.72C11.73 4.36 11.24 4.07 10.7 3.87L10.4 2H8.4L8.1 3.87C7.56 4.07 7.07 4.36 6.63 4.72L4.88 4.14L3.88 5.87L5.38 7C5.33 7.32 5.3 7.66 5.3 8C5.3 8.34 5.33 8.68 5.38 9L3.88 10.13L4.88 11.86L6.63 11.28C7.07 11.64 7.56 11.93 8.1 12.13L8.4 14H10.4L10.7 12.13C11.24 11.93 11.73 11.64 12.17 11.28L13.92 11.86L14.92 10.13L13.42 9C13.47 8.68 13.5 8.34 13.5 8Z" stroke="currentColor" strokeWidth="1.2"/></svg>
              Settings
              {!anyAvailable && <span className="text-destructive">!</span>}
            </button>
            <div className="flex items-center gap-1.5">
              <span
                className="w-1.5 h-1.5 rounded-full"
                style={{ background: connected ? "#4ade80" : "#ef4444" }}
              />
              <span className="text-xs text-muted-foreground">{connected ? "connected" : "offline"}</span>
            </div>
          </div>
        </div>
      </div>

      {/* SidebarInset (main content wrapper) */}
      <div className="relative flex min-w-0 w-full flex-1 flex-col bg-background">
        {mainView.kind === "welcome" && (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background items-center justify-center">
            {(!anyAvailable || projects.length === 0) ? (
              <div className="flex flex-col items-center gap-6 max-w-sm text-center">
                <div className="text-2xl font-bold text-foreground/10">kumbaya</div>
                <div className="text-sm text-muted-foreground">Multi-agent orchestration</div>

                <div className="flex flex-col gap-3 w-full mt-4">
                  {/* Step 1 */}
                  <div className={`flex items-center gap-3 p-3 rounded-lg border ${anyAvailable ? 'border-green-500/20 bg-green-500/5' : 'border-border bg-muted'}`}>
                    <span className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold ${anyAvailable ? 'bg-green-500/20 text-green-400' : 'bg-muted-foreground/20 text-muted-foreground'}`}>
                      {anyAvailable ? '\u2713' : '1'}
                    </span>
                    <span className={`text-sm flex-1 text-left ${anyAvailable ? 'text-green-400' : 'text-foreground'}`}>
                      {anyAvailable ? 'Harness installed' : 'Install a harness'}
                    </span>
                    {!anyAvailable && (
                      <button onClick={() => { setPreviousView(mainView); setMainView({ kind: "settings" }); }} className="text-xs text-primary bg-transparent border-none cursor-pointer underline underline-offset-2">
                        Settings
                      </button>
                    )}
                  </div>

                  {/* Step 2 */}
                  <div className={`flex items-center gap-3 p-3 rounded-lg border ${projects.length > 0 ? 'border-green-500/20 bg-green-500/5' : 'border-border bg-muted'}`}>
                    <span className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold ${projects.length > 0 ? 'bg-green-500/20 text-green-400' : 'bg-muted-foreground/20 text-muted-foreground'}`}>
                      {projects.length > 0 ? '\u2713' : '2'}
                    </span>
                    <span className={`text-sm flex-1 text-left ${projects.length > 0 ? 'text-green-400' : 'text-foreground'}`}>
                      {projects.length > 0 ? 'Project added' : 'Add a project'}
                    </span>
                    {projects.length === 0 && anyAvailable && (
                      <button onClick={() => setAddingProject(true)} className="text-xs text-primary bg-transparent border-none cursor-pointer underline underline-offset-2">
                        Add
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground/40">
                Select a session or create a new one
              </p>
            )}
          </div>
        )}

        {mainView.kind === "settings" && (
          <>
          <div className="px-5 py-2.5 border-b border-border flex items-center gap-2.5">
            <button
              onClick={() => setMainView(previousView)}
              className="flex items-center justify-center w-7 h-7 rounded-lg bg-transparent border-none text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground cursor-pointer"
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M10 4L6 8L10 12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/></svg>
            </button>
            <span className="text-sm font-semibold text-foreground">Settings</span>
          </div>
          <div className="flex-1 overflow-y-auto px-6 py-5">
            <HarnessesPanel
              harnesses={harnessStatuses}
              platform={serverPlatform}
              cmdOutput={cmdOutput}
              cmdRunning={cmdRunning}
              onInstall={(kind, cmd) => send("install_harness", { kind, cmd })}
              onUpdate={(kind, cmd) => send("update_harness", { kind, cmd })}
              onCheckUpdate={(kind) => send("check_updates", { kind })}
              onRefresh={() => send("refresh_harnesses", {})}
            />
          </div>
          </>
        )}

        {/* Context Menu */}
        {contextMenu && (
          <ContextMenu
            x={contextMenu.x}
            y={contextMenu.y}
            items={
              contextMenu.type === "project"
                ? [
                    {
                      label: "Remove project",
                      destructive: true,
                      onClick: () => removeProject(contextMenu.id),
                    },
                  ]
                : [
                    {
                      label: "Rename",
                      destructive: false,
                      onClick: () => startRenameSession(contextMenu.id),
                    },
                    {
                      label: "Delete session",
                      destructive: true,
                      onClick: () => removeSession(contextMenu.id, contextMenu.projectId),
                    },
                  ]
            }
            onClose={() => setContextMenu(null)}
          />
        )}

        {mainView.kind === "session" && currentSession && currentProject && (
          <SessionView
            session={currentSession}
            project={currentProject}
            isExecuting={isExecuting}
            harnessStatuses={harnessStatuses}
            harnessModels={harnessModels}
            connected={connected}
            anyAvailable={anyAvailable}
            messagesEndRef={messagesEndRef}
            onUpdateSession={(updater) => updateSession(currentSession.id, updater)}
            onRun={() => {
              if (currentSession.teamId) {
                executeSession(currentSession);
              } else {
                createTeamAndExecute(currentSession, currentProject);
              }
            }}
            onGoToSettings={() => {
              setPreviousView(mainView);
              setMainView({ kind: "settings" });
            }}
          />
        )}
      </div>
    </div>
  );
}

// --- Context Menu ---

function ContextMenu({ x, y, items, onClose }: {
  x: number;
  y: number;
  items: { label: string; destructive: boolean; onClick: () => void }[];
  onClose: () => void;
}) {
  useEffect(() => {
    const handler = () => onClose();
    document.addEventListener("click", handler);
    document.addEventListener("contextmenu", handler);
    return () => {
      document.removeEventListener("click", handler);
      document.removeEventListener("contextmenu", handler);
    };
  }, [onClose]);

  return (
    <div
      className="fixed z-50 bg-card border border-border rounded-lg shadow-lg py-1 min-w-[160px]"
      style={{ left: x, top: y }}
    >
      {items.map((item, i) => (
        <button
          key={i}
          onClick={(e) => { e.stopPropagation(); item.onClick(); onClose(); }}
          className={`block w-full text-left px-3 py-1.5 text-sm bg-transparent border-none cursor-pointer hover:bg-sidebar-accent ${item.destructive ? 'text-destructive' : 'text-foreground'}`}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

// --- Session View ---

function SessionView({
  session,
  project,
  isExecuting,
  harnessStatuses,
  harnessModels,
  connected,
  anyAvailable,
  messagesEndRef,
  onUpdateSession,
  onRun,
  onGoToSettings,
}: {
  session: Session;
  project: Project;
  isExecuting: boolean;
  harnessStatuses: HarnessStatus[];
  harnessModels: Record<string, string[]>;
  connected: boolean;
  anyAvailable: boolean;
  messagesEndRef: React.RefObject<HTMLDivElement | null>;
  onUpdateSession: (updater: (s: Session) => Session) => void;
  onRun: () => void;
  onGoToSettings: () => void;
}) {
  const disabled = !connected || !session.request.trim() || isExecuting || !anyAvailable;

  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      {/* Top bar */}
      <div className="px-5 py-2.5 border-b border-border flex items-center gap-2.5">
        <span className="text-sm font-semibold text-foreground">{session.name}</span>
        <span
          className="text-xs px-2 py-0.5 rounded-full font-semibold"
          style={{
            background: statusColors[session.status] + "22",
            color: statusColors[session.status],
          }}
        >
          {session.status}
        </span>
        <span className="text-xs px-2 py-0.5 rounded-full bg-muted text-muted-foreground ml-auto">
          {project.name}
        </span>
      </div>

      {/* Messages area */}
      <div className="flex-1 overflow-y-auto px-5 py-4">
        {session.messages.length === 0 && !session.result && (
          <div className="text-muted-foreground/40 text-center mt-12 leading-relaxed text-sm">
            {isExecuting
              ? "Waiting for agents to communicate..."
              : "Enter a request and click Run to start"}
          </div>
        )}

        {session.messages.map((msg) => (
          <MessageBubble key={msg.id} msg={msg} />
        ))}

        {session.result && (
          <div className="mt-4 p-3.5 bg-accent border border-border rounded-lg">
            <div className="text-xs font-semibold text-green-400 mb-1.5">
              Final Result
            </div>
            <pre className="m-0 whitespace-pre-wrap text-sm text-foreground">
              {session.result}
            </pre>
          </div>
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* Event log (collapsible at bottom) */}
      {session.log.length > 0 && (
        <div className="border-t border-border max-h-[120px] overflow-y-auto px-5 py-1.5">
          <div className="text-[10px] font-mono text-muted-foreground">
            {session.log.map((l, i) => (
              <div key={i}>{l}</div>
            ))}
          </div>
        </div>
      )}

      {/* Composer at bottom (t3code-style pill) */}
      <div className="px-3 pt-1.5 pb-3 sm:px-5 sm:pt-2 sm:pb-4">
        {!anyAvailable && (
          <div className="text-sm text-yellow-500 bg-yellow-500/10 px-3 py-2 rounded-lg mb-2 flex items-center justify-between max-w-3xl mx-auto">
            <span>No harnesses installed.</span>
            <button
              onClick={() => onGoToSettings()}
              className="text-xs text-yellow-400 underline underline-offset-2 bg-transparent border-none cursor-pointer"
            >
              Install now
            </button>
          </div>
        )}

        <div className="mx-auto w-full min-w-0 max-w-3xl">
          {/* Pill container */}
          <div className="rounded-[22px] p-px">
            <div className={`rounded-[20px] border bg-card transition-colors duration-200 ${
              session.request.trim() ? "border-ring/30" : "border-border"
            }`}>
              {/* Input area */}
              <div className="relative px-3 pt-3.5 pb-2 sm:px-4 sm:pt-4">
                <textarea
                  value={session.request}
                  onChange={(e) => onUpdateSession((s) => ({ ...s, request: e.target.value }))}
                  placeholder="Ask anything..."
                  className="block w-full max-h-[200px] min-h-[70px] overflow-y-auto whitespace-pre-wrap break-words bg-transparent text-[14px] leading-relaxed text-foreground focus:outline-none resize-none font-sans placeholder:text-muted-foreground/35"
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                      e.preventDefault();
                      onRun();
                    }
                  }}
                />
              </div>

              {/* Footer controls */}
              <div className="flex items-center justify-between px-2.5 pb-2.5 sm:px-3 sm:pb-3">
                {/* Left: team config controls */}
                <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto">
                  {!session.teamId ? (
                    <>
                      <select
                        value={session.leadRole}
                        onChange={(e) => onUpdateSession((s) => ({ ...s, leadRole: e.target.value }))}
                        className="bg-transparent border border-border rounded-full px-2.5 py-1 text-xs text-muted-foreground outline-none cursor-pointer hover:border-ring/30 hover:text-foreground transition-colors"
                      >
                        <option value="product-manager">PM</option>
                        <option value="tech-lead">Tech Lead</option>
                      </select>
                      <select
                        value={session.leadHarness}
                        onChange={(e) => onUpdateSession((s) => ({ ...s, leadHarness: e.target.value }))}
                        className="bg-transparent border border-border rounded-full px-2.5 py-1 text-xs text-muted-foreground outline-none cursor-pointer hover:border-ring/30 hover:text-foreground transition-colors"
                      >
                        {harnessStatuses.map((h) => (
                          <option key={h.kind} value={h.kind} disabled={!h.available}>
                            {h.kind === "claude-code" ? "Claude" : "Codex"}
                            {h.available ? "" : " (n/a)"}
                          </option>
                        ))}
                      </select>
                      <select
                        value={session.leadModel}
                        onChange={(e) => onUpdateSession((s) => ({ ...s, leadModel: e.target.value }))}
                        className="bg-transparent border border-border rounded-full px-2.5 py-1 text-xs text-muted-foreground outline-none cursor-pointer hover:border-ring/30 hover:text-foreground transition-colors"
                      >
                        {(harnessModels[session.leadHarness] ?? [session.leadModel]).map((m) => (
                          <option key={m} value={m}>{formatModelName(m)}</option>
                        ))}
                      </select>
                    </>
                  ) : (
                    <span className="text-xs text-muted-foreground/50 px-1">
                      {session.leadHarness === "claude-code" ? "Claude" : "Codex"} / {session.leadModel}
                    </span>
                  )}
                </div>

                {/* Right: send button */}
                <div className="flex shrink-0 items-center gap-2">
                  {isExecuting ? (
                    <button
                      onClick={onRun}
                      className="flex h-9 w-9 items-center justify-center rounded-full bg-rose-500/90 text-white transition-all duration-150 hover:bg-rose-500 hover:scale-105 cursor-pointer border-none sm:h-8 sm:w-8"
                      title="Stop"
                    >
                      <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor"><rect x="1" y="1" width="10" height="10" rx="1.5"/></svg>
                    </button>
                  ) : (
                    <button
                      onClick={onRun}
                      disabled={disabled}
                      className="flex h-9 w-9 items-center justify-center rounded-full bg-primary/90 text-primary-foreground transition-all duration-150 hover:bg-primary hover:scale-105 disabled:opacity-30 disabled:hover:scale-100 cursor-pointer border-none sm:h-8 sm:w-8"
                      title="Run (⌘↵)"
                    >
                      <svg width="14" height="14" viewBox="0 0 14 14" fill="none"><path d="M7 11V3M7 3L3 7M7 3L11 7" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/></svg>
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// --- Harnesses Panel ---

function HarnessesPanel({
  harnesses,
  platform,
  cmdOutput,
  cmdRunning,
  onInstall,
  onUpdate,
  onCheckUpdate,
  onRefresh,
}: {
  harnesses: HarnessStatus[];
  platform: string;
  cmdOutput: Record<string, string>;
  cmdRunning: Record<string, boolean>;
  onInstall: (kind: string, cmd: string) => void;
  onUpdate: (kind: string, cmd: string) => void;
  onCheckUpdate: (kind: string) => void;
  onRefresh: () => void;
}) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16, maxWidth: 600 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <SectionTitle>Harness Management</SectionTitle>
        <button onClick={onRefresh} style={{ ...smallBtnStyle, background: "#1a1a1a" }}>
          Refresh
        </button>
      </div>
      <div style={{ fontSize: "0.7rem", color: "#555", marginTop: -8 }}>
        Platform: <span style={{ color: "#888" }}>{platform}</span>
      </div>

      {harnesses.map((h) => (
        <HarnessCard
          key={h.kind}
          harness={h}
          platform={platform}
          cmdOutput={cmdOutput}
          cmdRunning={cmdRunning}
          onInstall={onInstall}
          onUpdate={onUpdate}
          onCheckUpdate={onCheckUpdate}
        />
      ))}
    </div>
  );
}

function HarnessCard({
  harness: h,
  platform,
  cmdOutput,
  cmdRunning,
  onInstall,
  onUpdate,
  onCheckUpdate,
}: {
  harness: HarnessStatus;
  platform: string;
  cmdOutput: Record<string, string>;
  cmdRunning: Record<string, boolean>;
  onInstall: (kind: string, cmd: string) => void;
  onUpdate: (kind: string, cmd: string) => void;
  onCheckUpdate: (kind: string) => void;
}) {
  const [showAlts, setShowAlts] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const info = h.install[platform];
  const installRequestId = Object.keys(cmdRunning).find(
    (k) => k.startsWith(`install-${h.kind}`) && cmdRunning[k],
  );
  const updateRequestId = Object.keys(cmdRunning).find(
    (k) => k.startsWith(`update-${h.kind}`) && cmdRunning[k],
  );
  const latestOutput = Object.entries(cmdOutput)
    .filter(([k]) => k.includes(h.kind))
    .sort(([a], [b]) => b.localeCompare(a))
    .at(0);

  const displayName = h.kind === "claude-code" ? "Claude Code" : "Codex";
  const isRunning = !!installRequestId || !!updateRequestId;

  // Close menu on outside click
  useEffect(() => {
    if (!menuOpen) return;
    const handler = () => setMenuOpen(false);
    document.addEventListener("click", handler);
    return () => document.removeEventListener("click", handler);
  }, [menuOpen]);

  return (
    <div
      style={{
        background: "#111",
        border: `1px solid ${h.available ? "#1a3a1a" : "#2a1a1a"}`,
        borderRadius: 8,
        padding: 14,
      }}
    >
      {/* Header */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          marginBottom: h.available && !h.updateAvailable ? 0 : 10,
        }}
      >
        <span
          style={{
            width: 10,
            height: 10,
            borderRadius: "50%",
            background: h.available ? "#4ade80" : "#ef4444",
          }}
        />
        <span style={{ fontWeight: 600, fontSize: "0.9rem" }}>{displayName}</span>
        {h.available && h.version && (
          <>
            <span style={{ fontSize: "0.7rem", color: "#888", marginLeft: "auto" }}>v{h.version}</span>
            {/* Action menu ellipsis */}
            <div style={{ position: "relative" }}>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  setMenuOpen(!menuOpen);
                }}
                style={{
                  background: "none",
                  border: "none",
                  color: "#666",
                  cursor: "pointer",
                  padding: "2px 4px",
                  fontSize: "1rem",
                  lineHeight: 1,
                }}
                title="Actions"
              >
                &#8942;
              </button>
              {menuOpen && (
                <div
                  style={{
                    position: "absolute",
                    right: 0,
                    top: "100%",
                    marginTop: 4,
                    background: "#1a1a1a",
                    border: "1px solid rgba(255,255,255,0.08)",
                    borderRadius: 6,
                    minWidth: 180,
                    zIndex: 10,
                    overflow: "hidden",
                    boxShadow: "0 4px 12px rgba(0,0,0,0.4)",
                  }}
                >
                  <MenuBtn
                    onClick={() => {
                      onCheckUpdate(h.kind);
                      setMenuOpen(false);
                    }}
                    label={h.lastChecked ? "Check for updates again" : "Check for updates"}
                  />
                  {h.updateCmd && (
                    <MenuBtn
                      onClick={() => {
                        onUpdate(h.kind, h.updateCmd!);
                        setMenuOpen(false);
                      }}
                      label="Force update"
                      disabled={isRunning}
                    />
                  )}
                  {info && (
                    <MenuBtn
                      onClick={() => {
                        window.open(info.docsUrl, "_blank");
                        setMenuOpen(false);
                      }}
                      label="Documentation"
                    />
                  )}
                </div>
              )}
            </div>
          </>
        )}
        {!h.available && (
          <span style={{ fontSize: "0.7rem", color: "#ef4444", marginLeft: "auto" }}>not installed</span>
        )}
      </div>

      {/* Update available banner */}
      {h.available && h.updateAvailable === true && h.latestVersion && h.updateCmd && (
        <div
          style={{
            marginTop: 8,
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "8px 10px",
            background: "#1a1500",
            border: "1px solid #3a2a00",
            borderRadius: 6,
          }}
        >
          <span style={{ fontSize: "0.75rem", color: "#f59e0b", flex: 1 }}>
            Update available: <strong>v{h.latestVersion}</strong>
          </span>
          <button
            onClick={() => onUpdate(h.kind, h.updateCmd!)}
            disabled={isRunning}
            style={{ ...smallBtnStyle, background: "#b45309", color: "#fff" }}
          >
            {updateRequestId ? "Updating..." : "Update"}
          </button>
        </div>
      )}

      {/* Up to date confirmation */}
      {h.available && h.updateAvailable === false && h.lastChecked && (
        <div style={{ marginTop: 6, fontSize: "0.65rem", color: "#4ade80" }}>
          Up to date {h.latestVersion ? `(latest: v${h.latestVersion})` : ""}
        </div>
      )}

      {/* Not installed — show install options */}
      {!h.available && info ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {info.prerequisites.length > 0 && (
            <div
              style={{
                fontSize: "0.7rem",
                color: "#f59e0b",
                background: "#1a1500",
                padding: "6px 8px",
                borderRadius: 4,
              }}
            >
              Prerequisites: {info.prerequisites.join(", ")}
            </div>
          )}

          <div>
            <div style={{ fontSize: "0.7rem", color: "#666", marginBottom: 4 }}>Recommended install:</div>
            <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
              <code style={codeStyle}>{info.installCmd}</code>
              <button
                onClick={() => onInstall(h.kind, info.installCmd)}
                disabled={isRunning}
                style={{ ...smallBtnStyle, background: "#2563eb" }}
              >
                {installRequestId ? "Installing..." : "Install"}
              </button>
            </div>
          </div>

          {info.alternatives.length > 0 && (
            <div>
              <button
                onClick={() => setShowAlts(!showAlts)}
                style={{ ...linkBtnStyle, fontSize: "0.7rem" }}
              >
                {showAlts ? "Hide" : "Show"} alternative methods ({info.alternatives.length})
              </button>
              {showAlts && (
                <div style={{ marginTop: 6, display: "flex", flexDirection: "column", gap: 6 }}>
                  {info.alternatives.map((alt) => (
                    <div key={alt.label} style={{ display: "flex", gap: 6, alignItems: "center" }}>
                      <span style={{ fontSize: "0.7rem", color: "#888", minWidth: 60 }}>{alt.label}:</span>
                      <code style={codeStyle}>{alt.cmd}</code>
                      <button
                        onClick={() => onInstall(h.kind, alt.cmd)}
                        disabled={isRunning}
                        style={smallBtnStyle}
                      >
                        Run
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Docs link */}
          <a
            href={info.docsUrl}
            target="_blank"
            rel="noopener"
            style={{ fontSize: "0.7rem", color: "#3b82f6" }}
          >
            Documentation &rarr;
          </a>
        </div>
      ) : null}

      {/* Command output */}
      {latestOutput && latestOutput[1] && (
        <div
          style={{
            marginTop: 10,
            background: "#0a0a0a",
            border: "1px solid rgba(255,255,255,0.08)",
            borderRadius: 4,
            padding: 8,
            maxHeight: 150,
            overflowY: "auto",
          }}
        >
          <pre
            style={{
              margin: 0,
              fontSize: "0.65rem",
              color: "#888",
              whiteSpace: "pre-wrap",
              fontFamily: "monospace",
            }}
          >
            {latestOutput[1]}
          </pre>
        </div>
      )}
    </div>
  );
}

// --- Shared Components ---

function MessageBubble({ msg }: { msg: ChannelMsg }) {
  const typeColors: Record<string, string> = {
    task_assignment: "#3b82f6",
    task_complete: "#4ade80",
    review_request: "#f59e0b",
    review_feedback: "#f59e0b",
    question: "#8b5cf6",
    answer: "#8b5cf6",
    plan_proposal: "#06b6d4",
    plan_feedback: "#06b6d4",
    broadcast: "#888",
  };
  const color = typeColors[msg.type] ?? "#555";

  return (
    <div className="py-2.5 border-b border-border last:border-b-0">
      <div className="flex items-center gap-1.5 mb-1 text-xs">
        <span className="font-medium text-foreground">
          {msg.fromAgent.split("-").slice(-1)[0]}
        </span>
        <span className="text-muted-foreground">{"\u2192"}</span>
        <span className="text-muted-foreground">{msg.toAgent.split("-").slice(-1)[0]}</span>
        <span
          className="ml-auto px-1.5 py-px rounded-sm text-[11px]"
          style={{
            background: color + "14",
            color,
          }}
        >
          {msg.type}
        </span>
      </div>
      <pre className="m-0 whitespace-pre-wrap text-sm leading-relaxed text-foreground/80">
        {msg.content.length > 3000 ? msg.content.slice(0, 3000) + "\n..." : msg.content}
      </pre>
    </div>
  );
}

function MenuBtn({
  onClick,
  label,
  disabled,
}: {
  onClick: () => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      style={{
        display: "block",
        width: "100%",
        textAlign: "left",
        padding: "8px 12px",
        background: "transparent",
        border: "none",
        borderBottom: "1px solid rgba(255,255,255,0.08)",
        color: disabled ? "#555" : "#ccc",
        fontSize: "0.75rem",
        cursor: disabled ? "default" : "pointer",
      }}
      onMouseEnter={(e) => {
        if (!disabled) e.currentTarget.style.background = "#222";
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.background = "transparent";
      }}
    >
      {label}
    </button>
  );
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <div className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">
      {children}
    </div>
  );
}

function Label({ text, children }: { text: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-0.5">
      <span className="text-xs text-muted-foreground">{text}</span>
      {children}
    </label>
  );
}

function Input({
  value,
  onChange,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
}) {
  return (
    <input
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      className="bg-background border border-border rounded-lg px-2 py-[7px] text-foreground text-sm font-sans outline-none"
    />
  );
}

function Select({
  value,
  onChange,
  options,
}: {
  value: string;
  onChange: (v: string) => void;
  options: string[];
}) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="bg-background border border-border rounded-lg px-2 py-[7px] text-foreground text-sm font-sans outline-none"
    >
      {options.map((o) => (
        <option key={o} value={o}>
          {o}
        </option>
      ))}
    </select>
  );
}

const codeStyle: React.CSSProperties = {
  flex: 1,
  background: "#0a0a0a",
  border: "1px solid rgba(255,255,255,0.08)",
  borderRadius: 4,
  padding: "5px 7px",
  fontSize: "0.65rem",
  color: "#888",
  fontFamily: "monospace",
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
};

const smallBtnStyle: React.CSSProperties = {
  background: "#222",
  color: "#ccc",
  border: "none",
  borderRadius: 4,
  padding: "5px 10px",
  fontSize: "0.7rem",
  fontWeight: 600,
  cursor: "pointer",
  whiteSpace: "nowrap",
};

const linkBtnStyle: React.CSSProperties = {
  background: "none",
  border: "none",
  color: "#3b82f6",
  cursor: "pointer",
  padding: 0,
};
