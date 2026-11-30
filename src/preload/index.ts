import { contextBridge, ipcRenderer } from 'electron'
import type { IpcRendererEvent } from 'electron'
import { IPC } from '../shared'
import type { WebpageSettingApi } from '../shared/api'
import type { AppSettings, PanelPath, WereadState, WindowCommand, WindowKind } from '../shared'
import type { AuthApiCall, AuthResponse, AuthState } from '../shared/auth'

function on<T>(channel: string, cb: (payload: T) => void): () => void {
  const handler = (_event: IpcRendererEvent, payload: T): void => cb(payload)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

const api: WebpageSettingApi = {
  getSettings: () => ipcRenderer.invoke(IPC.settingsGet),
  setSettings: (patch: Partial<AppSettings>) => ipcRenderer.invoke(IPC.settingsSet, patch),
  onSettingsChange: (cb) => on<AppSettings>(IPC.settingsChanged, cb),
  onCommand: (cb) => on<WindowCommand>(IPC.command, cb),

  openWindow: (kind: WindowKind) => ipcRenderer.invoke(IPC.windowOpen, kind),
  panelNavigate: (path: PanelPath) => ipcRenderer.invoke(IPC.panelNavigate, path),
  onPanelRoute: (cb) => on<PanelPath>(IPC.panelRoute, cb),
  hideAll: () => ipcRenderer.invoke(IPC.hideAll),
  showAll: () => ipcRenderer.invoke(IPC.showAll),
  toggleBoss: () => ipcRenderer.invoke(IPC.toggleBoss),

  windowControl: (action) => ipcRenderer.invoke(IPC.windowControl, action),
  resizeWindow: (width: number, height: number, target?: 'web' | 'panel') =>
    ipcRenderer.invoke(IPC.windowResize, width, height, target),
  resizeWindowBy: (edge: string, dx: number, dy: number) =>
    ipcRenderer.invoke(IPC.windowResizeBy, edge, dx, dy),
  moveWindowBy: (dx: number, dy: number) => ipcRenderer.invoke(IPC.windowMoveBy, dx, dy),
  debugLog: (message: string) => ipcRenderer.send(IPC.debugLog, message),
  setOpacity: (value) => ipcRenderer.invoke(IPC.setOpacity, value),
  fetchSiteTitle: (url: string) => ipcRenderer.invoke(IPC.fetchTitle, url),

  wereadGetState: () => ipcRenderer.invoke(IPC.wereadStateGet),
  onWereadState: (cb) => on<WereadState>(IPC.wereadState, cb),
  wereadLogout: () => ipcRenderer.invoke(IPC.wereadLogout),

  authGetState: () => ipcRenderer.invoke(IPC.stateGet),
  authApi: <T>(call: AuthApiCall) => ipcRenderer.invoke(IPC.api, call) as Promise<AuthResponse<T>>,
  onAuthStateChange: (cb) => on<AuthState>(IPC.stateChanged, cb),
  authServerStatus: () => ipcRenderer.invoke(IPC.serverStatus),
  authServerControl: (action) => ipcRenderer.invoke(IPC.serverControl, action),
  openAccount: () => ipcRenderer.invoke(IPC.openAccount),
  authOpenWeb: () => ipcRenderer.invoke(IPC.openWeb),
  logout: () => ipcRenderer.invoke(IPC.logout)
}

contextBridge.exposeInMainWorld('api', api)
