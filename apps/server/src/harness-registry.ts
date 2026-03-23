/**
 * Harness registry — detects installed harnesses, their versions,
 * and provides platform-specific install/update instructions.
 * Can check for newer versions via npm registry / GitHub.
 */

import { execSync } from "node:child_process";
import { platform } from "node:os";

export interface HarnessInstallInfo {
  installCmd: string;
  alternatives: { label: string; cmd: string }[];
  prerequisites: string[];
  docsUrl: string;
}

export interface HarnessStatus {
  kind: string;
  available: boolean;
  version: string | null;
  /** null = hasn't checked yet, true = newer version exists, false = up to date */
  updateAvailable: boolean | null;
  latestVersion: string | null;
  /** When the last update check happened (ms epoch), null if never checked */
  lastChecked: number | null;
  install: Record<string, HarnessInstallInfo>;
  updateCmd: string | null;
}

type Platform = "macos" | "linux" | "windows";

function detectPlatform(): Platform {
  const p = platform();
  if (p === "darwin") return "macos";
  if (p === "win32") return "windows";
  return "linux";
}

function execQuiet(cmd: string): string | null {
  try {
    return execSync(cmd, { stdio: ["pipe", "pipe", "pipe"], timeout: 10000 })
      .toString()
      .trim();
  } catch {
    return null;
  }
}

function detectClaudeCode(): Pick<HarnessStatus, "available" | "version"> {
  const versionOutput = execQuiet("claude --version");
  if (!versionOutput) return { available: false, version: null };
  const match = versionOutput.match(/(\d+\.\d+\.\d+)/);
  return {
    available: true,
    version: match ? match[1]! : versionOutput,
  };
}

function detectCodex(): Pick<HarnessStatus, "available" | "version"> {
  const versionOutput = execQuiet("codex --version");
  if (!versionOutput) return { available: false, version: null };
  const match = versionOutput.match(/(\d+\.\d+\.\d+)/);
  return {
    available: true,
    version: match ? match[1]! : versionOutput,
  };
}

/** Compare two semver strings. Returns true if latest > current. */
function isNewerVersion(current: string, latest: string): boolean {
  const c = current.split(".").map(Number);
  const l = latest.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((l[i] ?? 0) > (c[i] ?? 0)) return true;
    if ((l[i] ?? 0) < (c[i] ?? 0)) return false;
  }
  return false;
}

/** Fetch latest version from npm registry */
async function fetchNpmLatest(packageName: string): Promise<string | null> {
  try {
    const res = await fetch(`https://registry.npmjs.org/${packageName}/latest`, {
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { version?: string };
    return data.version ?? null;
  } catch {
    return null;
  }
}

/** Check for the latest version of a harness */
export async function checkForUpdate(
  kind: string,
  currentVersion: string,
): Promise<{ latestVersion: string | null; updateAvailable: boolean }> {
  let latestVersion: string | null = null;

  switch (kind) {
    case "claude-code":
      latestVersion = await fetchNpmLatest("@anthropic-ai/claude-code");
      break;
    case "codex":
      latestVersion = await fetchNpmLatest("@openai/codex");
      break;
  }

  if (!latestVersion) {
    return { latestVersion: null, updateAvailable: false };
  }

  return {
    latestVersion,
    updateAvailable: isNewerVersion(currentVersion, latestVersion),
  };
}

const CLAUDE_CODE_INSTALL: Record<string, HarnessInstallInfo> = {
  macos: {
    installCmd: "curl -fsSL https://claude.ai/install.sh | bash",
    alternatives: [
      { label: "Homebrew", cmd: "brew install --cask claude-code" },
      { label: "npm (legacy)", cmd: "npm install -g @anthropic-ai/claude-code" },
    ],
    prerequisites: [],
    docsUrl: "https://code.claude.com/docs/en/setup",
  },
  linux: {
    installCmd: "curl -fsSL https://claude.ai/install.sh | bash",
    alternatives: [
      { label: "npm (legacy)", cmd: "npm install -g @anthropic-ai/claude-code" },
    ],
    prerequisites: ["Node.js 18+ (for npm method only)"],
    docsUrl: "https://code.claude.com/docs/en/setup",
  },
  windows: {
    installCmd: "irm https://claude.ai/install.ps1 | iex",
    alternatives: [
      { label: "WinGet", cmd: "winget install Anthropic.ClaudeCode" },
      { label: "CMD", cmd: "curl -fsSL https://claude.ai/install.cmd -o install.cmd && install.cmd && del install.cmd" },
    ],
    prerequisites: ["Git for Windows"],
    docsUrl: "https://code.claude.com/docs/en/setup",
  },
};

const CODEX_INSTALL: Record<string, HarnessInstallInfo> = {
  macos: {
    installCmd: "npm install -g @openai/codex",
    alternatives: [
      { label: "Homebrew", cmd: "brew install --cask codex" },
    ],
    prerequisites: ["Node.js 22+"],
    docsUrl: "https://developers.openai.com/codex/quickstart",
  },
  linux: {
    installCmd: "npm install -g @openai/codex",
    alternatives: [],
    prerequisites: ["Node.js 22+"],
    docsUrl: "https://developers.openai.com/codex/quickstart",
  },
  windows: {
    installCmd: "npm install -g @openai/codex",
    alternatives: [
      { label: "WSL2 (recommended)", cmd: "wsl -- npm install -g @openai/codex" },
    ],
    prerequisites: ["Node.js 22+", "Windows 11", "WSL2 recommended"],
    docsUrl: "https://developers.openai.com/codex/quickstart",
  },
};

const UPDATE_CMDS: Record<string, Record<string, string>> = {
  "claude-code": {
    macos: "claude update",
    linux: "claude update",
    windows: "claude update",
  },
  codex: {
    macos: "npm install -g @openai/codex@latest",
    linux: "npm install -g @openai/codex@latest",
    windows: "npm install -g @openai/codex@latest",
  },
};

export function detectAllHarnesses(): HarnessStatus[] {
  const p = detectPlatform();

  const claude = detectClaudeCode();
  const codex = detectCodex();

  return [
    {
      kind: "claude-code",
      ...claude,
      updateAvailable: null,
      latestVersion: null,
      lastChecked: null,
      install: CLAUDE_CODE_INSTALL,
      updateCmd: UPDATE_CMDS["claude-code"]![p] ?? null,
    },
    {
      kind: "codex",
      ...codex,
      updateAvailable: null,
      latestVersion: null,
      lastChecked: null,
      install: CODEX_INSTALL,
      updateCmd: UPDATE_CMDS["codex"]![p] ?? null,
    },
  ];
}

export function getCurrentPlatform(): Platform {
  return detectPlatform();
}
