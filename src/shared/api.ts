import type { AppSettings, PanelPath, WereadState, WindowCommand, WindowKind } from './index'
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
  /** 在同一个面板窗口内切换首页/设置/我的，不新开窗口 */
  panelNavigate(path: PanelPath): Promise<void>
  onPanelRoute(cb: (path: PanelPath) => void): () => void

  windowControl(action: 'hide' | 'close'): Promise<void>
  quitChoice(choice: 'cancel' | 'quit' | 'tray', remember: boolean): Promise<void>
  /** target=web（默认）调整阅读窗口；target=panel 调整当前面板（软件）窗口 */
  resizeWindow(width: number, height: number, target?: 'web' | 'panel'): Promise<void>
  /** 按边缘方向增量缩放当前窗口（edge 含 n/s/e/w 组合，如 'ne'）。 */
  /** 返回调整后的实际窗口高度（DIP）；null 表示窗口已关闭或尺寸非法。
   *  混合 DPI 双屏下 setBounds 可能被钳制，调用方需回读比对。 */
  resizeWindowBy(edge: string, dx: number, dy: number): Promise<number | null>
  moveWindowBy(dx: number, dy: number): Promise<void>
  /** 一行模式：渲染层测出的一行文字高度（DIP）回报主进程，由主进程压缩阅读窗口。 */
  oneLineFit(height: number): Promise<void>
  /** 把一行诊断信息写进 trace.log（整行显示调试用）。 */
  debugLog(message: string): void
  setOpacity(value: number): Promise<void>
  /** 抓取网页标题（跟随重定向，失败时返回空串），用于"我的站点"自动搜索站点名。 */
  fetchSiteTitle(url: string): Promise<string>

  // 微信读书登录态：按默认会话 Cookie 判定；变化时主进程主动推送
  wereadGetState(): Promise<WereadState>
  onWereadState(cb: (state: WereadState) => void): () => void
  wereadLogout(): Promise<void>

  // 账号 / 会员 / 支付
  authGetState(): Promise<AuthState>
  authApi<T = unknown>(call: AuthApiCall): Promise<AuthResponse<T>>
  onAuthStateChange(cb: (state: AuthState) => void): () => void
  authServerStatus(): Promise<AuthServerInfo>
  authServerControl(action: 'start' | 'stop' | 'restart'): Promise<boolean>
  /** 登录/注册成功后直接进入网页浏览主页（账号窗口自动收起） */
  authOpenWeb(): Promise<void>
  logout(): Promise<void>
}
