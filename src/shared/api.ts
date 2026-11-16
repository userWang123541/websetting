import type { AppInfo, AppSettings, WindowCommand, WindowKind } from './index'

export interface ThiefApi {
  getSettings(): Promise<AppSettings>
  setSettings(patch: Partial<AppSettings>): Promise<AppSettings>
  onSettingsChange(cb: (settings: AppSettings) => void): () => void
  onCommand(cb: (command: WindowCommand) => void): () => void

  openWindow(kind: WindowKind): Promise<void>
  closeWindow(kind: WindowKind): Promise<void>
  focusWindow(kind: WindowKind): Promise<void>
  hideAll(): Promise<void>
  showAll(): Promise<void>
  toggleBoss(): Promise<void>
  destroyAll(): Promise<void>
  restoreFocus(): Promise<void>

  windowControl(action: 'hide' | 'close' | 'minimize'): Promise<void>
  resizeWindow(width: number, height: number): Promise<void>
  /** 按边缘方向增量缩放当前窗口（edge 含 n/s/e/w 组合，如 'ne'）。 */
  resizeWindowBy(edge: string, dx: number, dy: number): Promise<void>
  moveWindowBy(dx: number, dy: number): Promise<void>
  /** 把一行诊断信息写进 trace.log（整行显示调试用）。 */
  debugLog(message: string): void
  setOpacity(value: number): Promise<void>
  setAlwaysOnTop(value: boolean): Promise<void>
  setAutoLaunch(value: boolean): Promise<void>
  openExternal(url: string): Promise<void>
  getAppInfo(): Promise<AppInfo>
}
