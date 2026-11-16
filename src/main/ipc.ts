import { app, BrowserWindow, ipcMain, shell } from 'electron'
import { getSettings, setSettings } from './settings'
import { logTrace, withHookSuspended } from './mousehook'
import {
  applyAlwaysOnTop,
  clampOpacity,
  closeWindow,
  destroyAll,
  findKind,
  focusWindow,
  getWindow,
  hideAll,
  openWindow,
  restoreFocus,
  showAll,
  toggleBoss
} from './windows'
import { IPC } from '../shared'
import type { AppSettings, WindowKind } from '../shared'

export function registerIpc(): void {
  ipcMain.handle(IPC.settingsGet, () => getSettings())
  ipcMain.handle(IPC.settingsSet, (_event, patch: Partial<AppSettings>) => setSettings(patch))

  ipcMain.handle(IPC.windowOpen, (_event, kind: WindowKind) => openWindow(kind))
  ipcMain.handle(IPC.windowClose, (_event, kind: WindowKind) => closeWindow(kind))
  ipcMain.handle(IPC.windowFocus, (_event, kind: WindowKind) => focusWindow(kind))
  ipcMain.handle(IPC.hideAll, () => hideAll())
  ipcMain.handle(IPC.showAll, () => showAll())
  ipcMain.handle(IPC.toggleBoss, () => toggleBoss())
  ipcMain.handle(IPC.destroyAll, () => destroyAll())
  ipcMain.handle(IPC.restoreFocus, () => restoreFocus())

  ipcMain.handle(IPC.setOpacity, (event, value: number) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (win && !win.isDestroyed()) withHookSuspended(() => win.setOpacity(clampOpacity(value)))
  })
  ipcMain.handle(IPC.setAlwaysOnTop, (_event, value: boolean) => {
    setSettings({ alwaysOnTop: value })
    applyAlwaysOnTop(value)
  })
  ipcMain.handle(IPC.windowControl, (event, action: 'hide' | 'close' | 'minimize') => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || win.isDestroyed()) return
    withHookSuspended(() => {
      if (action === 'hide') win.hide()
      else if (action === 'minimize') win.minimize()
      else {
        const kind = findKind(win)
        if (kind === 'setting') win.hide()
        else win.close()
      }
    })
  })
  ipcMain.handle(IPC.windowResize, (_event, width: number, height: number) => {
    const win = getWindow('web')
    if (!win) return
    const bounds = win.getBounds()
    withHookSuspended(() => {
      win.setBounds({
        ...bounds,
        width: Math.max(1, Math.round(width)),
        height: Math.max(1, Math.round(height))
      })
    })
  })
  // 自定义边缘缩放：透明窗口在 Windows 上被剥离 WS_THICKFRAME，系统边缘拖拽
  // 缩放不可用，改由渲染层边缘热区每次传增量，主进程基于当前 bounds 应用。
  // 不设最小宽高（用户要求），仅防御非正数导致窗口消失。
  ipcMain.handle(IPC.windowResizeBy, (event, edge: string, dx: number, dy: number) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || win.isDestroyed()) return
    const safe = (value: number): number => (Number.isFinite(value) ? Math.round(value) : 0)
    const sx = safe(dx)
    const sy = safe(dy)
    const b = win.getBounds()
    const width = b.width + (edge.includes('e') ? sx : edge.includes('w') ? -sx : 0)
    const height = b.height + (edge.includes('s') ? sy : edge.includes('n') ? -sy : 0)
    if (width < 1 || height < 1) return
    const x = edge.includes('w') ? b.x + sx : b.x
    const y = edge.includes('n') ? b.y + sy : b.y
    withHookSuspended(() => {
      win.setBounds({ x, y, width, height })
    })
  })
  // 增量移动：每次基于当前 bounds 偏移，无需维护拖动状态或定时器
  ipcMain.handle(IPC.windowMoveBy, (event, dx: number, dy: number) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || win.isDestroyed()) return
    const bounds = win.getBounds()
    withHookSuspended(() => {
      win.setPosition(bounds.x + Math.round(dx), bounds.y + Math.round(dy))
    })
  })
  ipcMain.handle(IPC.setAutoLaunch, (_event, value: boolean) => {
    setSettings({ autoLaunch: value })
  })
  ipcMain.handle(IPC.openExternal, (_event, url: string) => {
    if (/^(https?|mailto):/i.test(url)) shell.openExternal(url)
  })
  // 渲染层诊断日志：整行显示排查用，写入 trace.log
  ipcMain.on(IPC.debugLog, (_event, message: unknown) => logTrace(String(message)))
  ipcMain.handle(IPC.appInfo, () => ({
    version: app.getVersion(),
    platform: process.platform,
    electron: process.versions.electron,
    chrome: process.versions.chrome
  }))
}
