import { contextBridge, ipcRenderer } from 'electron'
import type { IpcRendererEvent } from 'electron'
import { IPC } from '../shared'
import type { WebpageSettingApi } from '../shared/api'
import type { AppSettings, PanelPath, WereadReadingPreferences, WereadState, WindowCommand, WindowKind } from '../shared'

function on<T>(channel: string, cb: (payload: T) => void): () => void {
  const handler = (_event: IpcRendererEvent, payload: T): void => cb(payload)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

const api: WebpageSettingApi = {
  licenseStatus: () => ipcRenderer.invoke(IPC.licenseStatus),
  licenseActivate: (code: string) => ipcRenderer.invoke(IPC.licenseActivate, code),
  getSettings: () => ipcRenderer.invoke(IPC.settingsGet),
  setSettings: (patch: Partial<AppSettings>) => ipcRenderer.invoke(IPC.settingsSet, patch),
  onSettingsChange: (cb) => on<AppSettings>(IPC.settingsChanged, cb),
  onCommand: (cb) => on<WindowCommand>(IPC.command, cb),

  openWindow: (kind: WindowKind) => ipcRenderer.invoke(IPC.windowOpen, kind),
  onPanelRoute: (cb) => on<PanelPath>(IPC.panelRoute, cb),

  windowControl: (action) => ipcRenderer.invoke(IPC.windowControl, action),
  quitChoice: (choice) => ipcRenderer.invoke(IPC.quitChoice, choice),
  resizeWindowBy: (edge: string, dx: number, dy: number) =>
    ipcRenderer.invoke(IPC.windowResizeBy, edge, dx, dy),
  moveWindowBy: (dx: number, dy: number) => ipcRenderer.invoke(IPC.windowMoveBy, dx, dy),
  oneLineFit: (height: number | null, toolbarHeight = 0) => ipcRenderer.invoke(IPC.oneLineFit, height, toolbarHeight),
  debugLog: (message: string) => ipcRenderer.send(IPC.debugLog, message),
  fetchSiteTitle: (url: string) => ipcRenderer.invoke(IPC.fetchTitle, url),

  wereadGetState: () => ipcRenderer.invoke(IPC.wereadStateGet),
  onWereadState: (cb) => on<WereadState>(IPC.wereadState, cb),
  wereadLogout: () => ipcRenderer.invoke(IPC.wereadLogout),
  wereadReadingGet: () => ipcRenderer.invoke(IPC.wereadReadingGet),
  wereadReadingSet: (change: { theme: 'light' | 'dark' } | { fontSizeLevel: number }) =>
    ipcRenderer.invoke(IPC.wereadReadingSet, change) as Promise<WereadReadingPreferences>
}

contextBridge.exposeInMainWorld('api', api)
