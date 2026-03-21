/**
 * Kumbaya desktop app — Electron shell.
 *
 * Loads the web app and manages the server lifecycle.
 * The desktop app provides native OS integration: file system
 * access, terminal spawning, and system notifications.
 */

import { app, BrowserWindow } from "electron";
import * as path from "node:path";

const WEB_URL = process.env["KUMBAYA_WEB_URL"] ?? "http://localhost:4201";

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    title: "kumbaya",
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
    },
  });

  void win.loadURL(WEB_URL);
}

void app.whenReady().then(() => {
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
