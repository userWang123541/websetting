import { contextBridge, ipcRenderer } from 'electron'
import type { IpcRendererEvent } from 'electron'
import { IPC } from '../shared'
import type { ThiefApi } from '../shared/api'
import type { AppSettings, WindowCommand, WindowKind } from '../shared'

function on<T>(channel: string, cb: (payload: T) => void): () => void {
  const handler = (_event: IpcRendererEvent, payload: T): void => cb(payload)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

const api: ThiefApi = {
  getSettings: () => ipcRenderer.invoke(IPC.settingsGet),
  setSettings: (patch: Partial<AppSettings>) => ipcRenderer.invoke(IPC.settingsSet, patch),
  onSettingsChange: (cb) => on<AppSettings>(IPC.settingsChanged, cb),
  onCommand: (cb) => on<WindowCommand>(IPC.command, cb),

  openWindow: (kind: WindowKind) => ipcRenderer.invoke(IPC.windowOpen, kind),
  closeWindow: (kind: WindowKind) => ipcRenderer.invoke(IPC.windowClose, kind),
  focusWindow: (kind: WindowKind) => ipcRenderer.invoke(IPC.windowFocus, kind),
  hideAll: () => ipcRenderer.invoke(IPC.hideAll),
  showAll: () => ipcRenderer.invoke(IPC.showAll),
  toggleBoss: () => ipcRenderer.invoke(IPC.toggleBoss),
  destroyAll: () => ipcRenderer.invoke(IPC.destroyAll),
  restoreFocus: () => ipcRenderer.invoke(IPC.restoreFocus),

  windowControl: (action) => ipcRenderer.invoke(IPC.windowControl, action),
  resizeWindow: (width: number, height: number) =>
    ipcRenderer.invoke(IPC.windowResize, width, height),
  resizeWindowBy: (edge: string, dx: number, dy: number) =>
    ipcRenderer.invoke(IPC.windowResizeBy, edge, dx, dy),
  moveWindowBy: (dx: number, dy: number) => ipcRenderer.invoke(IPC.windowMoveBy, dx, dy),
  debugLog: (message: string) => ipcRenderer.send(IPC.debugLog, message),
  setOpacity: (value) => ipcRenderer.invoke(IPC.setOpacity, value),
  setAlwaysOnTop: (value) => ipcRenderer.invoke(IPC.setAlwaysOnTop, value),
  setAutoLaunch: (value) => ipcRenderer.invoke(IPC.setAutoLaunch, value),
  openExternal: (url) => ipcRenderer.invoke(IPC.openExternal, url),
  getAppInfo: () => ipcRenderer.invoke(IPC.appInfo)
}

contextBridge.exposeInMainWorld('api', api)
