import type { AppSettings, WindowCommand, WindowKind } from './index'
import type { AuthApiCall, AuthResponse, AuthState } from './auth'

export interface AuthServerInfo {
  running: boolean
  url: string
  port: number
  startedAt: number
}

export interface WebpageSettingApi {
  getSettings(): Promise<AppSettings>
  setSettings(patch: Partial<AppSettings>): Promise<AppSettings>
  onSettingsChange(cb: (settings: AppSettings) => void): () => void
  onCommand(cb: (command: WindowCommand) => void): () => void

  openWindow(kind: WindowKind): Promise<void>
  hideAll(): Promise<void>
  showAll(): Promise<void>
  toggleBoss(): Promise<void>

  windowControl(action: 'hide' | 'close'): Promise<void>
  resizeWindow(width: number, height: number): Promise<void>
  /** 按边缘方向增量缩放当前窗口（edge 含 n/s/e/w 组合，如 'ne'）。 */
  resizeWindowBy(edge: string, dx: number, dy: number): Promise<void>
  moveWindowBy(dx: number, dy: number): Promise<void>
  /** 把一行诊断信息写进 trace.log（整行显示调试用）。 */
  debugLog(message: string): void
  setOpacity(value: number): Promise<void>

  // 账号 / 会员 / 支付
  authGetState(): Promise<AuthState>
  authApi<T = unknown>(call: AuthApiCall): Promise<AuthResponse<T>>
  onAuthStateChange(cb: (state: AuthState) => void): () => void
  authServerStatus(): Promise<AuthServerInfo>
  authServerControl(action: 'start' | 'stop' | 'restart'): Promise<boolean>
  openAccount(): Promise<void>
  /** 登录/注册成功后直接进入网页浏览主页（账号窗口自动收起） */
  authOpenWeb(): Promise<void>
  logout(): Promise<void>
}
