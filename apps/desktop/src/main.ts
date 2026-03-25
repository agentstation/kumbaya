/**
 * Kumbaya desktop app — Electron main process.
 *
 * Professional Electron setup following t3code patterns:
 * - Context isolation + sandbox for security
 * - Native folder picker via IPC
 * - macOS titlebar integration
 * - Platform-specific icon loading
 * - Graceful shutdown handling
 */

import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from "electron";
import * as path from "node:path";

// Set app name before anything else — overrides "Electron" in dock & menu bar
app.setName("kumbaya");
// On macOS, override the About panel and dock name
if (process.platform === "darwin") {
  app.setAboutPanelOptions({
    applicationName: "kumbaya",
    applicationVersion: "0.1.0",
    copyright: "agentstation",
  });
}

const WEB_URL = process.env["KUMBAYA_WEB_URL"] ?? "http://localhost:4201";
const isDev = !app.isPackaged;

function getIconPath(): string {
  const resourcesDir = isDev
    ? path.join(__dirname, "..", "resources")
    : path.join(process.resourcesPath, "resources");

  switch (process.platform) {
    case "darwin":
      return path.join(resourcesDir, "icon.icns");
    case "win32":
      return path.join(resourcesDir, "icon.ico");
    default:
      return path.join(resourcesDir, "icon.png");
  }
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 800,
    minHeight: 500,
    title: "kumbaya",
    icon: getIconPath(),

    // macOS-specific
    ...(process.platform === "darwin"
      ? {
          titleBarStyle: "hiddenInset" as const,
          trafficLightPosition: { x: 16, y: 16 },
        }
      : {}),

    // Background matching our dark theme
    backgroundColor: "#0a0a0b",
    show: false, // show when ready to avoid flash

    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      preload: path.join(__dirname, "preload.js"),
    },
  });

  // Show window when content is ready (avoid white flash)
  win.once("ready-to-show", () => {
    win.show();
  });

  // Open external links in default browser
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: "deny" };
  });

  void win.loadURL(WEB_URL);

  return win;
}

// --- IPC Handlers ---

// Native folder picker dialog (matching t3code's pickFolder)
ipcMain.handle("pick-folder", async () => {
  const win = BrowserWindow.getFocusedWindow();
  if (!win) return null;
  const result = await dialog.showOpenDialog(win, {
    properties: ["openDirectory", "createDirectory"],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  return result.filePaths[0];
});

// Native confirm dialog
ipcMain.handle("show-confirm", async (_event, message: string) => {
  const win = BrowserWindow.getFocusedWindow();
  if (!win) return false;
  const result = await dialog.showMessageBox(win, {
    type: "question",
    buttons: ["Cancel", "Confirm"],
    defaultId: 1,
    message,
  });
  return result.response === 1;
});

// Open external URL (validate scheme to prevent arbitrary protocol handlers)
ipcMain.handle("open-external", async (_event, url: string) => {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return;
    }
    await shell.openExternal(url);
  } catch {
    // Invalid URL, ignore
  }
});

// --- App Lifecycle ---

void app.whenReady().then(() => {
  // Set custom application menu so menu bar says "kumbaya" not "Electron"
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: "kumbaya",
      submenu: [
        { role: "about", label: "About kumbaya" },
        { type: "separator" },
        { role: "services" },
        { type: "separator" },
        { role: "hide", label: "Hide kumbaya" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit", label: "Quit kumbaya" },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { role: "forceReload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    {
      label: "Window",
      submenu: [
        { role: "minimize" },
        { role: "zoom" },
        { type: "separator" },
        { role: "front" },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));

  // Set dock icon on macOS
  if (process.platform === "darwin") {
    try {
      const iconPath = path.join(
        isDev ? path.join(__dirname, "..", "resources") : process.resourcesPath,
        "icon.png",
      );
      const { nativeImage } = require("electron") as typeof import("electron");
      app.dock?.setIcon(nativeImage.createFromPath(iconPath));
    } catch {
      // Dock icon is nice-to-have, not critical
    }
  }

  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

// Graceful shutdown
const shutdown = () => {
  app.quit();
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
