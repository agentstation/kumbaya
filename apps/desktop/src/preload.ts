/**
 * Kumbaya preload script — context bridge for IPC.
 *
 * Exposes a typed bridge to the renderer process
 * matching t3code's desktopBridge pattern.
 */

import { contextBridge, ipcRenderer } from "electron";

const bridge = {
  /** Whether running in Electron desktop app */
  isDesktop: true as const,

  /** Open native folder picker dialog */
  pickFolder: (): Promise<string | null> =>
    ipcRenderer.invoke("pick-folder"),

  /** Show native confirm dialog */
  showConfirm: (message: string): Promise<boolean> =>
    ipcRenderer.invoke("show-confirm", message),

  /** Open URL in default browser */
  openExternal: (url: string): Promise<void> =>
    ipcRenderer.invoke("open-external", url),
};

contextBridge.exposeInMainWorld("kumbayaBridge", bridge);
